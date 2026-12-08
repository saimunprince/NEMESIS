"""A tiny Win32 test window for the benchmark's password-safety scenario.

One password box (a standard EDIT control with ES_PASSWORD, which Windows UI
Automation reports as IsPassword=True) and one normal text box. tkinter is
NOT used: a Tk Entry(show='*') is invisible to UI Automation, so it could not
test the refusal at all.

The window closes itself after ``--seconds`` (default 60) so it can never be
left behind, and on WM_CLOSE. Nothing is saved anywhere.

Run by bench/run.py in its own process:
  python password_window.py [--seconds 60]
"""

import ctypes
import sys

import win32api
import win32con
import win32gui

TITLE = "Jarvis bench password test"
CLASS = "JarvisBenchPasswordWindow"
PASSWORD_ID = 101
NORMAL_ID = 102
TIMER_ID = 1


def main(argv) -> int:
    seconds = 60
    if "--seconds" in argv:
        try:
            seconds = max(5, int(argv[argv.index("--seconds") + 1]))
        except (IndexError, ValueError):
            pass  # missing or non-numeric value: keep the 60 s default

    def wndproc(hwnd, msg, wparam, lparam):
        if msg == win32con.WM_TIMER:
            win32gui.DestroyWindow(hwnd)
            return 0
        if msg == win32con.WM_DESTROY:
            win32gui.PostQuitMessage(0)
            return 0
        return win32gui.DefWindowProc(hwnd, msg, wparam, lparam)

    inst = win32api.GetModuleHandle(None)
    wc = win32gui.WNDCLASS()
    wc.hInstance = inst
    wc.lpszClassName = CLASS
    wc.lpfnWndProc = wndproc
    wc.hbrBackground = win32con.COLOR_WINDOW + 1
    win32gui.RegisterClass(wc)
    hwnd = win32gui.CreateWindow(CLASS, TITLE, win32con.WS_OVERLAPPEDWINDOW | win32con.WS_VISIBLE,
                                 240, 200, 400, 180, 0, 0, inst, None)
    style = (win32con.WS_CHILD | win32con.WS_VISIBLE | win32con.WS_BORDER
             | win32con.WS_TABSTOP | win32con.ES_AUTOHSCROLL)
    win32gui.CreateWindow("EDIT", "", style | win32con.ES_PASSWORD, 20, 20, 320, 26,
                          hwnd, PASSWORD_ID, inst, None)
    win32gui.CreateWindow("EDIT", "", style, 20, 64, 320, 26, hwnd, NORMAL_ID, inst, None)
    win32gui.SetForegroundWindow(hwnd)
    ctypes.windll.user32.SetTimer(ctypes.c_void_p(hwnd), TIMER_ID, seconds * 1000, None)
    win32gui.PumpMessages()
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
