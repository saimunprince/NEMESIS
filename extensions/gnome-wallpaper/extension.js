// Jarvis Living Wallpaper: a small GNOME Shell extension (GNOME 45 to 50, ESM) shipped with Jarvis.
//
// Why it exists: on GNOME (Wayland, and X11 with Desktop Icons NG) an app cannot put its own
// window behind the desktop icons. The shell can. Jarvis opens one plain window titled
// "Jarvis Living Wallpaper" (electron/services/desktop-presence.js); this extension
//
//   1. finds that window (exact title, and the app id / WM class says jarvis or electron),
//   2. shows a live copy of it (a Clutter.Clone of its window actor) on top of the desktop
//      background of every monitor: under every window, Desktop Icons NG's icons included,
//      above the static picture. The copy is not clickable; clicks reach the desktop as before,
//   3. keeps the real window out of the way: on every workspace, below everything (under the
//      background itself, so it can never take a click), invisible, and left out of Alt+Tab,
//      the dash and the overview. If it gets the keyboard focus, the focus goes back to the
//      top window,
//   4. undoes all of that when the window closes or the extension is turned off.
//
// How Jarvis knows it worked, without D-Bus: the extension writes a tiny JSON file,
// $XDG_RUNTIME_DIR/jarvis-wallpaper/state.json = { attached, pid, at, version }, each time it
// picks the window up or lets it go. Jarvis reads that file (and `gnome-extensions info` for the
// extension's own state). Nothing else is read or written; no network, no settings.
//
// The overview's workspace backgrounds are left alone (they have rounded corners the copy would
// not follow); the overview shows the static picture there.
//
// Shell internals used (checked against GNOME Shell 50.1's own JS; private names may move in a
// later release, each use is guarded): BackgroundManager._createBackgroundActor and ._container,
// LayoutManager._bgManagers and ._backgroundGroup, Workspace / WorkspaceThumbnail
// ._isOverviewWindow.

import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import Clutter from 'gi://Clutter';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Background from 'resource:///org/gnome/shell/ui/background.js';
import * as Workspace from 'resource:///org/gnome/shell/ui/workspace.js';
import * as WorkspaceThumbnail from 'resource:///org/gnome/shell/ui/workspaceThumbnail.js';
import {Extension, InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';

/** The window title Jarvis gives its wallpaper window (desktop-presence.js says the same). */
const WALLPAPER_TITLE = 'Jarvis Living Wallpaper';
/** Any of these in the app id / WM class (lower case). Packaged: "jarvis"; a dev run: "electron". */
const APP_HINTS = ['jarvis', 'electron'];
const STATE_DIR = 'jarvis-wallpaper';
const FADE_IN_MS = 600;

/** Is this Jarvis's wallpaper window? */
function isWallpaperWindow(win) {
    if (!win || win.get_title?.() !== WALLPAPER_TITLE)
        return false;
    const ids = [
        win.get_wm_class?.(),
        win.get_wm_class_instance?.(),
        win.get_gtk_application_id?.(),
        win.get_sandboxed_app_id?.(),
    ].filter(Boolean).join(' ').toLowerCase();
    // A window with no id at all is still taken on the title alone (it is unusual enough).
    return ids === '' || APP_HINTS.some(h => ids.includes(h));
}

/** The box around all monitors, in stage (logical) pixels. */
function monitorsBox() {
    const ms = Main.layoutManager.monitors;
    if (!ms.length)
        return {x: 0, y: 0, width: global.stage.width, height: global.stage.height};
    const x = Math.min(...ms.map(m => m.x));
    const y = Math.min(...ms.map(m => m.y));
    const right = Math.max(...ms.map(m => m.x + m.width));
    const bottom = Math.max(...ms.map(m => m.y + m.height));
    return {x, y, width: right - x, height: bottom - y};
}

export default class JarvisWallpaperExtension extends Extension {
    enable() {
        this._win = null;          // the wallpaper's Meta.Window
        this._actor = null;        // its Meta.WindowActor (the clone's source)
        this._saved = null;        // what we changed on the window, to undo
        this._winIds = [];         // signals on the window
        this._layers = new Set();  // { bgActor, wrapper, clone, destroyId }, one per monitor background
        this._watched = new Map(); // windows whose title may still change -> signal ids
        this._retryId = 0;

        this._injections = new InjectionManager();
        this._patchShell();

        this._ids = [
            [global.display, global.display.connect('window-created', (_d, w) => this._watch(w))],
            [global.display, global.display.connect('restacked', () => this._keepBelow())],
            [global.display, global.display.connect('notify::focus-window', () => this._giveFocusAway())],
            [Main.layoutManager, Main.layoutManager.connect('monitors-changed', () => this._layoutAll())],
        ];
        for (const actor of global.get_window_actors())
            this._watch(actor.meta_window);
        this._writeState();
    }

    disable() {
        this._untrack(true);
        for (const win of [...this._watched.keys()])
            this._unwatch(win);
        for (const [obj, id] of this._ids)
            obj.disconnect(id);
        this._ids = [];
        if (this._retryId) {
            GLib.source_remove(this._retryId);
            this._retryId = 0;
        }
        this._injections.clear();
        this._injections = null;
        this._watched = null;
        this._layers = null;
    }

    // ── Finding the window ────────────────────────────────────────────────

    _watch(win) {
        if (!win || this._watched.has(win) || this._check(win))
            return;
        // The title and id can arrive after the window is created: look again when they change.
        const ids = [
            win.connect('notify::title', () => this._check(win)),
            win.connect('notify::wm-class', () => this._check(win)),
            win.connect('unmanaged', () => this._unwatch(win)),
        ];
        this._watched.set(win, ids);
    }

    _unwatch(win) {
        const ids = this._watched?.get(win);
        if (!ids)
            return;
        for (const id of ids)
            win.disconnect(id);
        this._watched.delete(win);
    }

    _check(win) {
        if (this._win || !isWallpaperWindow(win))
            return false;
        this._unwatch(win);
        this._track(win);
        return true;
    }

    // ── Taking it over and letting it go ──────────────────────────────────

    _track(win) {
        const actor = win.get_compositor_private();
        if (!actor) {
            // The actor normally exists at 'window-created'; if not, try once more when idle.
            if (!this._retryId) {
                this._retryId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                    this._retryId = 0;
                    if (!this._win && win.get_compositor_private())
                        this._track(win);
                    return GLib.SOURCE_REMOVE;
                });
            }
            return;
        }
        this._win = win;
        this._actor = actor;
        this._saved = {opacity: actor.opacity, stuck: !win.is_on_all_workspaces()};

        // A minimised window or one on another workspace is not painted, and neither is its copy.
        if (win.minimized)
            win.unminimize();
        if (this._saved.stuck)
            win.stick();
        win.make_below();
        // Invisible itself; the copy draws it (a clone paints its source at the clone's opacity).
        actor.opacity = 0;

        this._winIds = [
            win.connect('unmanaged', () => this._untrack(false)),
            win.connect('size-changed', () => this._layoutAll()),
            win.connect('notify::minimized', () => {
                if (win.minimized)
                    win.unminimize();
            }),
        ];
        this._keepBelow();
        this._decorateAll();
        this._giveFocusAway();
        this._writeState();
    }

    /** @param {boolean} restore the window is still there: give it back as it was (minimised). */
    _untrack(restore) {
        for (const layer of [...(this._layers ?? [])])
            this._removeLayer(layer);
        const win = this._win;
        if (win) {
            for (const id of this._winIds)
                win.disconnect(id);
        }
        this._winIds = [];
        if (restore && win && this._actor && win.get_compositor_private()) {
            // The shell is turning the extension off while Jarvis still runs: the window must not
            // turn into a big black window over the user's work. It goes back to normal and is
            // minimised; Jarvis sees attached=false in the state file and closes it.
            this._actor.opacity = this._saved?.opacity ?? 255;
            if (this._saved?.stuck)
                win.unstick();
            win.unmake_below();
            win.minimize();
        }
        this._win = null;
        this._actor = null;
        this._saved = null;
        this._writeState();
    }

    /** Below everything, even the background group: it can never take a click or show itself. */
    _keepBelow() {
        const actor = this._actor;
        const parent = actor?.get_parent();
        if (parent && parent.get_first_child() !== actor)
            parent.set_child_below_sibling(actor, null);
    }

    _giveFocusAway() {
        if (!this._win || global.display.focus_window !== this._win)
            return;
        const ws = global.workspace_manager.get_active_workspace();
        // get_tab_list is patched to leave the wallpaper out.
        const next = global.display.get_tab_list(Meta.TabList.NORMAL, ws)[0];
        const time = global.get_current_time();
        if (next)
            next.activate(time);
        else
            global.display.unset_input_focus?.(time);
    }

    // ── The copies on the desktop background ──────────────────────────────

    _decorateAll() {
        for (const mgr of Main.layoutManager._bgManagers ?? [])
            this._decorate(mgr.backgroundActor);
    }

    _decorate(bgActor) {
        if (!this._actor || !bgActor || [...this._layers].some(l => l.bgActor === bgActor))
            return;
        // A clipped box the size of this monitor holds a copy of the whole window, shifted so this
        // monitor shows its own part. The background actor paints its picture first, then this.
        const wrapper = new Clutter.Actor({name: 'jarvis-wallpaper', reactive: false, clip_to_allocation: true, opacity: 0});
        const clone = new Clutter.Clone({source: this._actor, reactive: false});
        wrapper.add_child(clone);
        bgActor.add_child(wrapper);
        const layer = {bgActor, wrapper, clone, destroyId: 0};
        layer.destroyId = bgActor.connect('destroy', () => this._layers?.delete(layer));
        this._layers.add(layer);
        this._layout(layer);
        wrapper.ease({opacity: 255, duration: FADE_IN_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
    }

    _removeLayer(layer) {
        this._layers.delete(layer);
        layer.bgActor.disconnect(layer.destroyId);
        layer.wrapper.destroy();
    }

    _layout(layer) {
        const win = this._win;
        const mon = Main.layoutManager.monitors[layer.bgActor.monitor];
        if (!win || !mon)
            return;
        const box = monitorsBox();
        const frame = win.get_frame_rect();
        const buffer = win.get_buffer_rect();
        if (frame.width <= 0 || frame.height <= 0)
            return;
        // Jarvis sizes the window to all monitors; any difference (scaling) is stretched away.
        const sx = box.width / frame.width;
        const sy = box.height / frame.height;
        layer.wrapper.set_position(0, 0);
        layer.wrapper.set_size(mon.width, mon.height);
        layer.clone.set_size(buffer.width * sx, buffer.height * sy);
        layer.clone.set_position(
            box.x - mon.x - (frame.x - buffer.x) * sx,
            box.y - mon.y - (frame.y - buffer.y) * sy);
    }

    _layoutAll() {
        for (const layer of this._layers ?? [])
            this._layout(layer);
    }

    // ── Keeping the window out of the shell's lists ───────────────────────

    _patchShell() {
        const isOurs = w => Boolean(w) && w === this._win;
        const ext = this;
        const override = (proto, name, make) => {
            if (proto && typeof proto[name] === 'function')
                this._injections.overrideMethod(proto, name, make);
        };

        // Each new desktop background (wallpaper changed, monitor added) gets its copy too.
        override(Background.BackgroundManager.prototype, '_createBackgroundActor', original => function (...args) {
            const actor = original.apply(this, args);
            if (this._container === Main.layoutManager._backgroundGroup)
                ext._decorate(actor);
            return actor;
        });
        // Alt+Tab and the window switchers.
        override(Meta.Display.prototype, 'get_tab_list', original => function (...args) {
            return original.apply(this, args).filter(w => !isOurs(w));
        });
        // The dash and app menus.
        override(Shell.App.prototype, 'get_windows', original => function (...args) {
            return original.apply(this, args).filter(w => !isOurs(w));
        });
        // Window lists from other extensions ask this.
        override(Meta.Window.prototype, 'is_skip_taskbar', original => function (...args) {
            return isOurs(this) || original.apply(this, args);
        });
        // The overview's window picker and its workspace thumbnails.
        override(Workspace.Workspace?.prototype, '_isOverviewWindow', original => function (win, ...rest) {
            return !isOurs(win) && original.call(this, win, ...rest);
        });
        override(WorkspaceThumbnail.WorkspaceThumbnail?.prototype, '_isOverviewWindow', original => function (win, ...rest) {
            return !isOurs(win?.get_meta_window?.()) && original.call(this, win, ...rest);
        });
    }

    // ── Telling Jarvis ────────────────────────────────────────────────────

    _writeState() {
        try {
            const dir = GLib.build_filenamev([GLib.get_user_runtime_dir(), STATE_DIR]);
            GLib.mkdir_with_parents(dir, 0o700);
            const state = {
                attached: Boolean(this._win),
                pid: this._win ? this._win.get_pid() : 0,
                at: Date.now(),
                version: this.metadata?.version ?? 0,
            };
            GLib.file_set_contents(GLib.build_filenamev([dir, 'state.json']), JSON.stringify(state));
        } catch (e) {
            console.warn(`[jarvis-wallpaper] state file not written: ${e.message}`);
        }
    }
}
