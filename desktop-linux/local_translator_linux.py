#!/usr/bin/env python3
"""
Ubuntu / Linux Desktop & PDF Selection Translator (GTK3)

Features:
- Watches X11 PRIMARY selection (works natively in Evince PDF, Okular, VS Code, Terminal, Firefox, etc.)
  and pops up a compact floating "译" icon near the cursor.
- Clicking the icon opens a native 4-edge/4-corner resizable floating translation popup streaming from
  the local Codex translation server (http://127.0.0.1:18765/api/translate).
- Supports `--once` mode for global keyboard shortcuts on both X11 and Wayland (e.g. bind Alt+T in
  Ubuntu Settings -> Keyboard -> Custom Shortcuts to:
  `python3 /path/to/desktop-linux/local_translator_linux.py --once`).
"""

import argparse
import json
import os
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
from gi.repository import Gdk, GLib, Gtk, Pango  # noqa: E402

SERVER_URL = os.environ.get("TRANSLATOR_URL", "http://127.0.0.1:18765").rstrip("/")
DEFAULT_MODEL = os.environ.get("TRANSLATOR_MODEL", "gpt-6-luna")
DEFAULT_EFFORT = os.environ.get("TRANSLATOR_EFFORT", "none")
CONFIG_DIR = os.path.expanduser("~/.config/selection-translator")
CONFIG_PATH = os.path.join(CONFIG_DIR, "linux-desktop.json")


def load_config():
    cfg = {
        "width": 400,
        "height": 260,
        "targetLang": "auto",
        "model": DEFAULT_MODEL,
        "effort": DEFAULT_EFFORT,
        "cleanPdf": True,
        "hideInChrome": True,
    }
    try:
        if os.path.exists(CONFIG_PATH):
            with open(CONFIG_PATH, "r", encoding="utf-8") as f:
                cfg.update(json.load(f))
    except Exception:
        pass
    return cfg


def save_config(cfg):
    try:
        os.makedirs(CONFIG_DIR, exist_ok=True)
        with open(CONFIG_PATH, "w", encoding="utf-8") as f:
            json.dump(cfg, f, indent=2)
    except Exception:
        pass


def get_active_window_class():
    """Returns lowercased WM_CLASS on X11 so we can optionally avoid double icons inside Chrome."""
    if not shutil.which("xdotool"):
        return ""
    try:
        wid = subprocess.check_output(["xdotool", "getactivewindow"], stderr=subprocess.DEVNULL, timeout=0.5).decode().strip()
        if not wid:
            return ""
        out = subprocess.check_output(["xprop", "-id", wid, "WM_CLASS"], stderr=subprocess.DEVNULL, timeout=0.5).decode()
        return out.lower()
    except Exception:
        return ""


def get_pointer_pos():
    display = Gdk.Display.get_default()
    if not display:
        return 300, 300
    seat = display.get_default_seat()
    pointer = seat.get_pointer() if seat else None
    if not pointer:
        return 300, 300
    _, x, y = pointer.get_position()
    return int(x), int(y)


def read_selection_cli():
    """Reads PRIMARY selection (then CLIPBOARD fallback) via Wayland/X11 CLI tools."""
    cmds = []
    if os.environ.get("WAYLAND_DISPLAY") and shutil.which("wl-paste"):
        cmds.extend([
            ["wl-paste", "--primary", "--no-newline"],
            ["wl-paste", "--no-newline"],
        ])
    if shutil.which("xclip"):
        cmds.extend([
            ["xclip", "-o", "-selection", "primary"],
            ["xclip", "-o", "-selection", "clipboard"],
        ])
    elif shutil.which("xsel"):
        cmds.extend([
            ["xsel", "-op"],
            ["xsel", "-ob"],
        ])
    for cmd in cmds:
        try:
            out = subprocess.check_output(cmd, stderr=subprocess.DEVNULL, timeout=1.0).decode("utf-8", errors="ignore").strip()
            if out:
                return out
        except Exception:
            continue
    return ""


def install_css():
    css = b"""
    .lct-trigger-btn {
        background-color: #2563eb;
        color: #ffffff;
        font-weight: 700;
        font-size: 14px;
        border-radius: 8px;
        border: 1px solid rgba(255, 255, 255, 0.25);
        padding: 0;
    }
    .lct-trigger-btn:hover {
        background-color: #1d4ed8;
    }
    .lct-source-label {
        color: #64748b;
        font-size: 12px;
    }
    .lct-status-label {
        color: #64748b;
        font-size: 11px;
    }
    .lct-result-view {
        font-size: 14px;
    }
    """
    provider = Gtk.CssProvider()
    provider.load_from_data(css)
    Gtk.StyleContext.add_provider_for_screen(
        Gdk.Screen.get_default(), provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
    )


class TranslationPopup(Gtk.Window):
    """Native resizable floating popup (all 4 edges and 4 corners resizable by GTK/WM)."""

    def __init__(self, cfg, exit_on_close=False):
        super().__init__(type=Gtk.WindowType.TOPLEVEL)
        self.cfg = cfg
        self.exit_on_close = exit_on_close
        self.current_text = ""
        self.current_translation = ""
        self.pinned = False
        self.cancel_event = threading.Event()
        self.active_req_id = 0

        self.set_title("划词翻译 · Local Codex")
        self.set_keep_above(True)
        self.set_skip_taskbar_hint(True)
        self.set_resizable(True)
        self.set_size_request(280, 180)
        self.set_default_size(int(cfg.get("width", 400)), int(cfg.get("height", 260)))

        # Custom compact HeaderBar keeps native WM 4-edge & 4-corner resize handles!
        hb = Gtk.HeaderBar()
        hb.set_show_close_button(False)
        hb.set_title("翻译")
        hb.set_subtitle(f"{cfg['model']} · {cfg['effort']}")
        self.header_bar = hb
        self.set_titlebar(hb)

        self.lang_combo = Gtk.ComboBoxText()
        self.lang_combo.append("auto", "自动")
        self.lang_combo.append("zh", "译为中文")
        self.lang_combo.append("en", "译为英文")
        self.lang_combo.set_active_id(cfg.get("targetLang", "auto"))
        self.lang_combo.connect("changed", self._on_lang_changed)

        retry_btn = Gtk.Button.new_from_icon_name("view-refresh-symbolic", Gtk.IconSize.BUTTON)
        retry_btn.set_tooltip_text("重新翻译")
        retry_btn.connect("clicked", lambda *_: self.start_translate(no_cache=True))

        self.pin_btn = Gtk.ToggleButton()
        self.pin_btn.set_image(Gtk.Image.new_from_icon_name("view-pin-symbolic", Gtk.IconSize.BUTTON))
        self.pin_btn.set_tooltip_text("固定窗口")
        self.pin_btn.connect("toggled", self._on_pin_toggled)

        close_btn = Gtk.Button.new_from_icon_name("window-close-symbolic", Gtk.IconSize.BUTTON)
        close_btn.set_tooltip_text("关闭 (Esc)")
        close_btn.connect("clicked", lambda *_: self.hide_popup(force=True))

        hb.pack_end(close_btn)
        hb.pack_end(self.pin_btn)
        hb.pack_end(retry_btn)
        hb.pack_end(self.lang_combo)

        vbox = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=0)
        self.add(vbox)

        # Source preview (2 lines max)
        self.source_label = Gtk.Label()
        self.source_label.set_xalign(0)
        self.source_label.set_line_wrap(True)
        self.source_label.set_lines(2)
        self.source_label.set_ellipsize(Pango.EllipsizeMode.END)
        self.source_label.set_margin_start(12)
        self.source_label.set_margin_end(12)
        self.source_label.set_margin_top(8)
        self.source_label.set_margin_bottom(8)
        self.source_label.get_style_context().add_class("lct-source-label")
        vbox.pack_start(self.source_label, False, False, 0)
        vbox.pack_start(Gtk.Separator(orientation=Gtk.Orientation.HORIZONTAL), False, False, 0)

        # Scrollable translation output
        scroll = Gtk.ScrolledWindow()
        scroll.set_policy(Gtk.PolicyType.NEVER, Gtk.PolicyType.AUTOMATIC)
        self.text_view = Gtk.TextView()
        self.text_view.set_editable(False)
        self.text_view.set_cursor_visible(False)
        self.text_view.set_wrap_mode(Gtk.WrapMode.WORD_CHAR)
        self.text_view.set_left_margin(12)
        self.text_view.set_right_margin(12)
        self.text_view.set_top_margin(10)
        self.text_view.set_bottom_margin(10)
        self.text_view.get_style_context().add_class("lct-result-view")
        self.text_buf = self.text_view.get_buffer()
        scroll.add(self.text_view)
        vbox.pack_start(scroll, True, True, 0)

        vbox.pack_start(Gtk.Separator(orientation=Gtk.Orientation.HORIZONTAL), False, False, 0)

        # Footer
        footer = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
        footer.set_margin_start(12)
        footer.set_margin_end(10)
        footer.set_margin_top(6)
        footer.set_margin_bottom(6)

        self.status_label = Gtk.Label(label="准备就绪")
        self.status_label.set_xalign(0)
        self.status_label.get_style_context().add_class("lct-status-label")
        footer.pack_start(self.status_label, True, True, 0)

        self.copy_btn = Gtk.Button(label="复制译文")
        self.copy_btn.set_sensitive(False)
        self.copy_btn.connect("clicked", self._on_copy)
        footer.pack_end(self.copy_btn, False, False, 0)
        vbox.pack_start(footer, False, False, 0)

        self.connect("key-press-event", self._on_key_press)
        self.connect("focus-out-event", self._on_focus_out)
        self.connect("configure-event", self._on_configure)
        self.connect("delete-event", self._on_delete)

    def _on_key_press(self, _w, event):
        if event.keyval == Gdk.KEY_Escape:
            self.hide_popup(force=True)
            return True
        return False

    def _on_focus_out(self, _w, _event):
        if not self.pinned and not self.exit_on_close:
            GLib.timeout_add(120, self._check_hide_if_unfocused)
        return False

    def _check_hide_if_unfocused(self):
        if not self.pinned and not self.is_active():
            self.hide_popup(force=False)
        return False

    def _on_configure(self, _w, event):
        if event.width >= 280 and event.height >= 180:
            self.cfg["width"] = event.width
            self.cfg["height"] = event.height
            save_config(self.cfg)
        return False

    def _on_delete(self, _w, _event):
        self.hide_popup(force=True)
        return True

    def _on_pin_toggled(self, btn):
        self.pinned = btn.get_active()

    def _on_lang_changed(self, _combo):
        lang = self.lang_combo.get_active_id() or "auto"
        self.cfg["targetLang"] = lang
        save_config(self.cfg)
        if self.current_text:
            self.start_translate(no_cache=False)

    def _on_copy(self, _btn):
        if not self.current_translation:
            return
        cb = Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD)
        cb.set_text(self.current_translation, -1)
        cb.store()
        self.copy_btn.set_label("✓ 已复制")
        GLib.timeout_add(1400, lambda: self.copy_btn.set_label("复制译文") or False)

    def hide_popup(self, force=False):
        if self.pinned and not force:
            return
        self.cancel_event.set()
        if self.exit_on_close:
            Gtk.main_quit()
        else:
            self.hide()
            if force:
                self.pinned = False
                self.pin_btn.set_active(False)

    def show_and_translate(self, text, x=None, y=None):
        self.current_text = text.strip()
        if not self.current_text:
            return
        self.source_label.set_text(self.current_text.replace("\n", " "))
        self.resize(int(self.cfg.get("width", 400)), int(self.cfg.get("height", 260)))

        if x is not None and y is not None:
            screen = Gdk.Screen.get_default()
            sw = screen.get_width() if screen else 1920
            sh = screen.get_height() if screen else 1080
            w = int(self.cfg.get("width", 400))
            h = int(self.cfg.get("height", 260))
            px = max(12, min(x - 20, sw - w - 12))
            py = y + 18
            if py + h > sh - 12:
                py = max(12, y - h - 18)
            self.move(px, py)

        self.show_all()
        self.present()
        self.start_translate(no_cache=False)

    def start_translate(self, no_cache=False):
        self.cancel_event.set()
        self.cancel_event = threading.Event()
        cancel_ev = self.cancel_event
        self.active_req_id += 1
        req_id = self.active_req_id

        self.current_translation = ""
        self.copy_btn.set_sensitive(False)
        self.copy_btn.set_label("复制译文")
        self.text_buf.set_text("正在用本地 Codex 翻译...")
        self.status_label.set_text("连接本地 Codex...")

        payload = {
            "text": self.current_text,
            "targetLang": self.lang_combo.get_active_id() or "auto",
            "model": self.cfg.get("model", DEFAULT_MODEL),
            "effort": self.cfg.get("effort", DEFAULT_EFFORT),
            "cleanPdf": bool(self.cfg.get("cleanPdf", True)),
            "stream": True,
            "noCache": bool(no_cache),
        }

        def worker():
            req = urllib.request.Request(
                f"{SERVER_URL}/api/translate",
                data=json.dumps(payload).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            first_delta = True
            try:
                with urllib.request.urlopen(req, timeout=45) as resp:
                    for raw_line in resp:
                        if cancel_ev.is_set():
                            return
                        line = raw_line.decode("utf-8", errors="ignore").strip()
                        if not line.startswith("data:"):
                            continue
                        try:
                            evt = json.loads(line[5:].strip())
                        except Exception:
                            continue
                        etype = evt.get("type")
                        if etype == "start":
                            m = evt.get("model", payload["model"])
                            e = evt.get("effort", payload["effort"])
                            GLib.idle_add(self._ui_start, req_id, m, e)
                        elif etype == "delta":
                            delta = evt.get("delta", "")
                            if delta:
                                is_first = first_delta
                                first_delta = False
                                GLib.idle_add(self._ui_delta, req_id, delta, is_first)
                        elif etype == "done":
                            GLib.idle_add(
                                self._ui_done,
                                req_id,
                                evt.get("text", ""),
                                evt.get("durationMs", 0),
                                bool(evt.get("cached", False)),
                            )
                        elif etype == "error":
                            GLib.idle_add(self._ui_error, req_id, evt.get("error", "翻译失败"))
            except Exception as err:
                if not cancel_ev.is_set():
                    msg = f"无法连接本地翻译服务 ({SERVER_URL})：{err}"
                    GLib.idle_add(self._ui_error, req_id, msg)

        threading.Thread(target=worker, daemon=True).start()

    def _ui_start(self, req_id, model, effort):
        if req_id != self.active_req_id:
            return False
        self.header_bar.set_subtitle(f"{model} · {effort}")
        self.status_label.set_text("翻译中...")
        return False

    def _ui_delta(self, req_id, delta, is_first):
        if req_id != self.active_req_id:
            return False
        if is_first:
            self.current_translation = delta
            self.text_buf.set_text(delta)
        else:
            self.current_translation += delta
            end_iter = self.text_buf.get_end_iter()
            self.text_buf.insert(end_iter, delta)
        self.copy_btn.set_sensitive(bool(self.current_translation.strip()))
        return False

    def _ui_done(self, req_id, final_text, duration_ms, cached):
        if req_id != self.active_req_id:
            return False
        if final_text:
            self.current_translation = final_text
            self.text_buf.set_text(final_text)
        self.copy_btn.set_sensitive(bool(self.current_translation.strip()))
        if cached:
            self.status_label.set_text(f"缓存命中 · {duration_ms}ms")
        else:
            self.status_label.set_text(f"完成 · {duration_ms / 1000.0:.1f}s")
        return False

    def _ui_error(self, req_id, err_msg):
        if req_id != self.active_req_id:
            return False
        self.text_buf.set_text(err_msg)
        self.status_label.set_text("出错")
        return False


class TriggerIcon(Gtk.Window):
    """Small floating top-right icon button that pops up when text is selected on Ubuntu/X11."""

    def __init__(self, on_click):
        super().__init__(type=Gtk.WindowType.POPUP)
        self.set_keep_above(True)
        self.set_accept_focus(False)
        self.set_decorated(False)
        self.set_default_size(32, 32)
        self.hide_timer = None

        btn = Gtk.Button(label="译")
        btn.set_size_request(32, 32)
        btn.set_tooltip_text("点击翻译 (Local Codex)")
        btn.get_style_context().add_class("lct-trigger-btn")
        btn.connect("clicked", lambda *_: (self.hide_icon(), on_click()))
        self.add(btn)

    def show_at_top_right(self, x, y):
        screen = Gdk.Screen.get_default()
        sw = screen.get_width() if screen else 1920
        sh = screen.get_height() if screen else 1080
        px = max(8, min(x + 10, sw - 42))
        py = max(8, min(y - 40, sh - 42))
        self.move(px, py)
        self.show_all()

        if self.hide_timer:
            GLib.source_remove(self.hide_timer)
        self.hide_timer = GLib.timeout_add(4500, self._auto_hide)

    def _auto_hide(self):
        self.hide_timer = None
        self.hide()
        return False

    def hide_icon(self):
        if self.hide_timer:
            GLib.source_remove(self.hide_timer)
            self.hide_timer = None
        self.hide()


class LinuxSelectionDaemon:
    def __init__(self, cfg):
        self.cfg = cfg
        self.popup = TranslationPopup(cfg, exit_on_close=False)
        self.trigger = TriggerIcon(self._on_trigger_clicked)
        self.pending_text = ""
        self.pending_pos = (300, 300)
        self.last_text = ""
        self.last_ts = 0.0
        self.debounce_id = None

        self.primary_cb = Gtk.Clipboard.get(Gdk.SELECTION_PRIMARY)
        self.primary_cb.connect("owner-change", self._on_primary_changed)

    def _on_primary_changed(self, _cb, _event):
        if self.debounce_id:
            GLib.source_remove(self.debounce_id)
        # Debounce slightly so mouse drag finishes before popping icon
        self.debounce_id = GLib.timeout_add(160, self._read_primary)

    def _read_primary(self):
        self.debounce_id = None
        if self.popup.is_visible() and self.popup.is_active():
            return False
        if self.cfg.get("hideInChrome", True):
            wm_class = get_active_window_class()
            if "google-chrome" in wm_class or "chromium" in wm_class:
                return False

        self.primary_cb.request_text(self._on_text_received)
        return False

    def _on_text_received(self, _cb, text):
        if not text:
            return
        cleaned = text.strip()
        if not cleaned or len(cleaned) > 8000:
            return
        now = time.time()
        if cleaned == self.last_text and now - self.last_ts < 0.8:
            return
        self.last_text = cleaned
        self.last_ts = now
        x, y = get_pointer_pos()
        self.pending_text = cleaned
        self.pending_pos = (x, y)
        self.trigger.show_at_top_right(x, y)

    def _on_trigger_clicked(self):
        if self.pending_text:
            x, y = self.pending_pos
            self.popup.show_and_translate(self.pending_text, x=x, y=y)


def main():
    parser = argparse.ArgumentParser(description="Local Codex Selection Translator for Ubuntu/Linux")
    parser.add_argument("--once", action="store_true", help="Translate current selection/clipboard immediately (ideal for Wayland/X11 shortcut)")
    parser.add_argument("--text", type=str, default="", help="Translate explicit text directly")
    args = parser.parse_args()

    install_css()
    cfg = load_config()

    if args.once or args.text:
        text = args.text.strip() or read_selection_cli()
        if not text:
            # Fallback to GTK PRIMARY then CLIPBOARD
            for sel in (Gdk.SELECTION_PRIMARY, Gdk.SELECTION_CLIPBOARD):
                t = Gtk.Clipboard.get(sel).wait_for_text()
                if t and t.strip():
                    text = t.strip()
                    break
        if not text:
            sys.exit(0)
        x, y = get_pointer_pos()
        popup = TranslationPopup(cfg, exit_on_close=True)
        popup.show_and_translate(text, x=x, y=y)
        Gtk.main()
        return

    LinuxSelectionDaemon(cfg)
    Gtk.main()


if __name__ == "__main__":
    main()
