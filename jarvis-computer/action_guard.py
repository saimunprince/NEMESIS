"""Action guard — planner ke code ko eval kiye baghair chalana (E-05).

Agent S3 ka planner screenshot dekh kar ek fenced code block likhta hai, jaise
``agent.click("The OK button", 1, "left")``. Upstream
(``gui_agents/s3/utils/common_utils.py::create_pyautogui_code``) us string ko
seedha ``eval()`` karta hai. Screenshot par jo kuch bhi ho (web page, email,
chat) wo planner ko behka sakta hai — aur ``agent.open(__import__('os')...)``
jaisa ek jawab sidecar ke andar poora Python chala deta.

Yahan ``eval`` ki jagah:

1. ``ast.parse(code, mode="eval")`` — sirf EK expression.
2. Wo expression sirf ``agent.<allowed>(...)`` ho: ek Call, func ek Attribute,
   us ke neeche ``Name('agent')``. Koi aur naam, attribute chain, subscript,
   nested call, lambda, comprehension, f-string, ``*args``/``**kw`` nahi.
3. Har argument literal ho: str, int, float, bool, None, aur in ki list /
   tuple / dict (manfi number bhi). ``ast.literal_eval`` se value banti hai.
4. Har action ke arguments ki qisam bhi jaanchi jati hai — kyunki ACI kuch
   values (``wait`` ka time, ``scroll`` ke clicks, ``hotkey`` ki keys) bina
   ``repr`` ke us pyautogui code mein jor deta hai jo baad mein exec hota hai.
5. Phir asli agent object par ``getattr(agent, name)(*args, **kwargs)`` —
   ``eval`` kahin nahi.

Jo bhi is se bahar ho wo ``ActionRefused`` uthata hai. Upstream worker har
exception ko pakar kar step ko ``agent.wait`` bana deta hai, aur formatter
planner ko dobara likhne ko kehta hai — yani step mehfooz tareeqe se fail hota
hai, sidecar nahi girta.
"""

from __future__ import annotations

import ast
import inspect
import math
import re
from typing import Any, Callable, Dict, List, Optional, Tuple

# Bohat lamba code ya gehri nesting parser ko hi thaka sakti hai.
MAX_CODE_CHARS = 20_000
MAX_LITERAL_DEPTH = 4
MAX_WAIT_S = 60.0


class ActionRefused(ValueError):
    """Planner ka code allow-list se bahar tha. Message user/log ke liye saaf."""


# ── argument validators ────────────────────────────────────────────────────
#
# ACI (gui_agents/s3/agents/grounding.py::OSWorldACI) kuch values ko repr()
# karke code mein daalta hai (mehfooz), kuch ko kachcha:
#   click        num_clicks  -> f"clicks={num_clicks}"     (kachcha)
#   scroll       clicks      -> f"vscroll({clicks})"       (kachcha)
#   wait         time        -> f"time.sleep({time})"      (kachcha)
#   hotkey       keys        -> f"'{key}'"                 (kachcha, quotes ke andar)
#   hold_and_press press_keys -> f"'{key}'"                (kachcha, quotes ke andar)
#   highlight_text_span button -> f"button='{button}'"     (kachcha, quotes ke andar)
# Isi liye qisam ki jaanch zaroori hai, sirf "literal hai" kaafi nahi.

_KEY_RE = re.compile(r"^[\x20-\x7e]{1,32}$")  # printable ASCII ...
_KEY_BAD = set("'\"\\")  # ... magar quote / backslash nahi (string se bahar na nikle)
_BUTTONS = {"left", "middle", "right"}


def _is_int(v: Any) -> bool:
    return isinstance(v, int) and not isinstance(v, bool)


def _is_num(v: Any) -> bool:
    return (isinstance(v, (int, float)) and not isinstance(v, bool)
            and math.isfinite(float(v)))


def _str(v: Any) -> bool:
    return isinstance(v, str)


def _opt_str(v: Any) -> bool:
    return v is None or isinstance(v, str)


def _bool(v: Any) -> bool:
    return isinstance(v, bool)


def _button(v: Any) -> bool:
    return isinstance(v, str) and v in _BUTTONS


def _key(v: Any) -> bool:
    return isinstance(v, str) and bool(_KEY_RE.match(v)) and not (_KEY_BAD & set(v))


def _keys(v: Any) -> bool:
    return isinstance(v, (list, tuple)) and len(v) <= 10 and all(_key(k) for k in v)


def _str_list(v: Any) -> bool:
    return isinstance(v, (list, tuple)) and all(isinstance(s, str) for s in v)


def _num_clicks(v: Any) -> bool:
    return _is_int(v) and 1 <= v <= 5


def _scroll_clicks(v: Any) -> bool:
    return _is_int(v) and -100 <= v <= 100


def _wait_time(v: Any) -> bool:
    return _is_num(v) and 0 <= v <= MAX_WAIT_S


# Gap #18: element actions name an index into the UI element list (uia.py).
MAX_ELEMENT_INDEX = 999


def _element_index(v: Any) -> bool:
    return _is_int(v) and 0 <= v <= MAX_ELEMENT_INDEX


# Allow-list: OSWorldACI ke @agent_action methods (grounding.py) — un mein se
# do JAAN BUJH KAR bahar hain:
#   set_cell_values  — LibreOffice/uno ka Python code banata hai, dict ko
#                      str.format se code mein jorta hai (injection), aur
#                      Windows par chalta bhi nahi.
#   call_code_agent  — code agent (arbitrary Python/Bash) env=None se band hai.
ALLOWED_ACTIONS: Dict[str, Dict[str, Callable[[Any], bool]]] = {
    "click": {"element_description": _str, "num_clicks": _num_clicks,
              "button_type": _button, "hold_keys": _keys},
    "switch_applications": {"app_code": _str},
    "open": {"app_or_filename": _str},
    "type": {"element_description": _opt_str, "text": _str,
             "overwrite": _bool, "enter": _bool},
    "save_to_knowledge": {"text": _str_list},
    "drag_and_drop": {"starting_description": _str, "ending_description": _str,
                      "hold_keys": _keys},
    "highlight_text_span": {"starting_phrase": _str, "ending_phrase": _str,
                            "button": _button},
    "scroll": {"element_description": _str, "clicks": _scroll_clicks, "shift": _bool},
    "hotkey": {"keys": _keys},
    "hold_and_press": {"hold_keys": _keys, "press_keys": _keys},
    "wait": {"time": _wait_time},
    "done": {},
    "fail": {},
    # Gap #18 (uia.py): act on an element of the accessibility tree by index.
    # Their code is a call into uia.UiaActions with repr()'d, type-checked
    # values only.
    "click_element": {"element_index": _element_index},
    "type_into": {"element_index": _element_index, "text": _str,
                  "overwrite": _bool, "enter": _bool},
    "select_element": {"element_index": _element_index},
}

REFUSED_ACTIONS = frozenset({"set_cell_values", "call_code_agent"})


# ── AST checks ─────────────────────────────────────────────────────────────

def _check_literal(node: ast.AST, depth: int = 0) -> None:
    if depth > MAX_LITERAL_DEPTH:
        raise ActionRefused("argument is nested too deeply")
    if isinstance(node, ast.Constant):
        v = node.value
        if v is None or isinstance(v, (str, bool, int, float)):
            return
        raise ActionRefused(f"literal of type {type(v).__name__} is not allowed")
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.USub, ast.UAdd)):
        inner = node.operand
        if (isinstance(inner, ast.Constant) and isinstance(inner.value, (int, float))
                and not isinstance(inner.value, bool)):
            return
        raise ActionRefused("sign is only allowed on a number")
    if isinstance(node, (ast.List, ast.Tuple)):
        for el in node.elts:
            if isinstance(el, ast.Starred):
                raise ActionRefused("starred element is not allowed")
            _check_literal(el, depth + 1)
        return
    if isinstance(node, ast.Dict):
        for k, v in zip(node.keys, node.values):
            if k is None:
                raise ActionRefused("dict unpacking is not allowed")
            _check_literal(k, depth + 1)
            _check_literal(v, depth + 1)
        return
    raise ActionRefused(f"argument must be a literal, got {type(node).__name__}")


def _literal(node: ast.AST) -> Any:
    try:
        return ast.literal_eval(node)
    except (ValueError, TypeError, SyntaxError, RecursionError, MemoryError) as err:
        raise ActionRefused(f"argument is not a valid literal ({type(err).__name__})") from None


def parse_action(code: str) -> Tuple[str, List[Any], Dict[str, Any]]:
    """Code ko jaancho. Lautata hai (method, args, kwargs) ya ActionRefused."""
    if not isinstance(code, str):
        raise ActionRefused("action code is not a string")
    src = code.strip()
    if not src:
        raise ActionRefused("action code is empty")
    if len(src) > MAX_CODE_CHARS:
        raise ActionRefused("action code is too long")
    try:
        tree = ast.parse(src, mode="eval")
    except (SyntaxError, ValueError, RecursionError, MemoryError) as err:
        raise ActionRefused(f"action is not a single expression ({type(err).__name__})") from None

    call = tree.body
    if not isinstance(call, ast.Call):
        raise ActionRefused("action must be a single call agent.<action>(...)")
    func = call.func
    if not (isinstance(func, ast.Attribute) and isinstance(func.value, ast.Name)
            and func.value.id == "agent" and isinstance(func.ctx, ast.Load)):
        raise ActionRefused("action must call a method directly on `agent`")
    name = func.attr
    if name in REFUSED_ACTIONS:
        raise ActionRefused(f"action agent.{name} is disabled")
    if name not in ALLOWED_ACTIONS:
        raise ActionRefused(f"action agent.{name} is not allowed")

    args: List[Any] = []
    for a in call.args:
        if isinstance(a, ast.Starred):
            raise ActionRefused("starred arguments are not allowed")
        _check_literal(a)
        args.append(_literal(a))
    kwargs: Dict[str, Any] = {}
    for kw in call.keywords:
        if kw.arg is None:
            raise ActionRefused("**kwargs are not allowed")
        if kw.arg in kwargs:
            raise ActionRefused(f"argument {kw.arg!r} given twice")
        _check_literal(kw.value)
        kwargs[kw.arg] = _literal(kw.value)
    return name, args, kwargs


def _validate_args(method: Callable[..., Any], name: str,
                   args: List[Any], kwargs: Dict[str, Any]) -> None:
    spec = ALLOWED_ACTIONS[name]
    try:
        bound = inspect.signature(method).bind(*args, **kwargs)
    except TypeError as err:
        raise ActionRefused(f"bad arguments for agent.{name}: {err}") from None
    for param, value in bound.arguments.items():
        check = spec.get(param)
        if check is None:
            raise ActionRefused(f"agent.{name} does not take {param!r}")
        if not check(value):
            raise ActionRefused(f"agent.{name}: invalid value for {param!r}")


def dispatch(agent: Any, code: str) -> Any:
    """Allow-list se guzar kar asli method chalao — eval ke baghair."""
    name, args, kwargs = parse_action(code)
    method = getattr(agent, name, None)
    if method is None or not callable(method):
        raise ActionRefused(f"agent has no action {name!r}")
    _validate_args(method, name, args, kwargs)
    return method(*args, **kwargs)


def check(code: str) -> Optional[str]:
    """Sirf jaanch (koi call nahi). None = theek, warna refusal ki wajah."""
    try:
        parse_action(code)
    except ActionRefused as err:
        return str(err)
    return None


def guarded_create_pyautogui_code(agent: Any, code: str, obs: Dict) -> str:
    """``common_utils.create_pyautogui_code`` ka mehfooz badal (same signature)."""
    # Pehle jaancho, phir screenshot — refuse hone wala code kuch bhi na chhoe.
    parse_action(code)
    agent.assign_screenshot(obs)  # grounding ke liye zaroori (upstream jaisa)
    return dispatch(agent, code)


guarded_create_pyautogui_code.__jarvis_guarded__ = True  # type: ignore[attr-defined]


# Jin modules ne `create_pyautogui_code` ka naam apne andar import kiya hai.
# `from x import f` naam ki copy banata hai, is liye har ek ko alag patch karna
# parta hai — sirf common_utils badalna kaafi nahi.
_PATCH_TARGETS = (
    "gui_agents.s3.utils.common_utils",
    "gui_agents.s3.utils.formatters",
    "gui_agents.s3.agents.worker",
)


def install() -> None:
    """gui_agents ka har eval raasta guard se guzaro. Fail-closed: kuch na mile to raise."""
    import importlib

    for mod_name in _PATCH_TARGETS:
        mod = importlib.import_module(mod_name)
        if not hasattr(mod, "create_pyautogui_code"):
            raise RuntimeError(f"{mod_name}.create_pyautogui_code not found; refusing to run unguarded")
        mod.create_pyautogui_code = guarded_create_pyautogui_code
    for mod_name in _PATCH_TARGETS:
        mod = importlib.import_module(mod_name)
        if getattr(mod.create_pyautogui_code, "__jarvis_guarded__", False) is not True:
            raise RuntimeError(f"{mod_name}.create_pyautogui_code is not guarded")
