use std::collections::BTreeMap;

/// Builds the Tauri WebView initialization script that runs before React mounts.
///
/// Responsibilities on `http://127.0.0.1:<port>`:
/// 1. Synchronously hydrates persisted `repograph.*` localStorage preferences (theme, sidebar/drawer/rail
///    widths) from the initial desktop snapshot so there is zero theme or layout flash across dynamic ports.
/// 2. Intercepts `localStorage.setItem` / `removeItem` for `repograph.*` keys and mirrors them to Rust
///    (`desktop_set_pref`) so preferences survive dynamic port changes and restarts.
/// 3. Reconciles live preferences from Rust (`desktop_get_prefs`) when switching projects in-session so
///    changes made in Project A immediately carry into Project B.
/// 4. Tracks hash changes (`desktop_set_last_hash`) so reopening Repograph returns to the last view.
/// 5. Provides `Ctrl+Shift+O` shortcut to jump back to the project launcher.
pub fn build_init_script(initial_prefs: &BTreeMap<String, String>) -> String {
    let prefs_json = serde_json::to_string(initial_prefs).unwrap_or_else(|_| "{}".into());
    format!(
        r#"(function () {{
  if (window.__repographDesktopBridgeInstalled) return;
  window.__repographDesktopBridgeInstalled = true;

  var isLoopback = window.location.protocol === 'http:' && window.location.hostname === '127.0.0.1';
  if (!isLoopback) return;

  var initialPrefs = {prefs_json};

  function isManagedKey(key) {{
    return typeof key === 'string' && key.indexOf('repograph.') === 0 && key !== 'repograph.mockReadOnly';
  }}

  function invokeDesktop(cmd, args) {{
    try {{
      var invoker = (window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke)
        || (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke);
      if (typeof invoker === 'function') {{
        return invoker(cmd, args || {{}});
      }}
    }} catch (_e) {{}}
    return Promise.resolve(null);
  }}

  var rawSetItem = Storage.prototype.setItem;
  var rawRemoveItem = Storage.prototype.removeItem;
  var syncing = false;

  function applyPrefsToDom(prefs) {{
    if (!prefs || typeof prefs !== 'object') return;
    syncing = true;
    try {{
      var keys = Object.keys(prefs);
      for (var i = 0; i < keys.length; i++) {{
        var k = keys[i];
        if (!isManagedKey(k)) continue;
        var val = prefs[k];
        if (typeof val === 'string') {{
          try {{ rawSetItem.call(window.localStorage, k, val); }} catch (_e) {{}}
        }}
      }}
      var theme = prefs['repograph.theme'];
      if (theme === 'paper' || theme === 'stone') {{
        document.documentElement.dataset.theme = theme;
      }}
      var widthProps = [
        ['repograph.navigation-width', '--navigation-user'],
        ['repograph.drawer-width', '--drawer-user'],
      ];
      for (var j = 0; j < widthProps.length; j++) {{
        var w = Number(prefs[widthProps[j][0]]);
        if (Number.isFinite(w) && w > 0) {{
          document.documentElement.style.setProperty(widthProps[j][1], Math.round(w) + 'px');
        }}
      }}
    }} finally {{
      syncing = false;
    }}
  }}

  // 1. Synchronous hydration before React renders (prevents theme/width flash).
  applyPrefsToDom(initialPrefs);

  // 2. Mirror subsequent writes back to desktop persistent config.
  Storage.prototype.setItem = function (key, value) {{
    rawSetItem.call(this, key, value);
    if (!syncing && this === window.localStorage && isManagedKey(key)) {{
      invokeDesktop('desktop_set_pref', {{ key: String(key), value: String(value) }});
    }}
  }};

  Storage.prototype.removeItem = function (key) {{
    rawRemoveItem.call(this, key);
    if (!syncing && this === window.localStorage && isManagedKey(key)) {{
      invokeDesktop('desktop_set_pref', {{ key: String(key), value: null }});
    }}
  }};

  // 3. Reconcile any preference changed earlier in the same desktop session (after switching projects).
  invokeDesktop('desktop_get_prefs', {{}}).then(function (livePrefs) {{
    if (livePrefs && typeof livePrefs === 'object') {{
      applyPrefsToDom(livePrefs);
    }}
  }}).catch(function () {{}});

  // 4. Persist current route hash so reopening returns directly to the last view (e.g. #/assets).
  var lastReportedHash = '';
  function reportHash() {{
    var h = window.location.hash || '';
    if (h.indexOf('#/') === 0 && h !== lastReportedHash) {{
      lastReportedHash = h;
      invokeDesktop('desktop_set_last_hash', {{ hash: h }});
    }}
  }}
  window.addEventListener('hashchange', reportHash);
  window.addEventListener('DOMContentLoaded', reportHash);
  window.setTimeout(reportHash, 200);

  // 5. Keyboard shortcut Ctrl+Shift+O -> return to Project Launcher.
  window.addEventListener('keydown', function (event) {{
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === 'o') {{
      event.preventDefault();
      invokeDesktop('desktop_show_launcher', {{}});
    }}
  }}, true);
}})();
"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn init_script_embeds_initial_prefs_and_guards_loopback_origin() {
        let mut prefs = BTreeMap::new();
        prefs.insert("repograph.theme".into(), "stone".into());
        prefs.insert("repograph.navigation-width".into(), "240".into());
        let script = build_init_script(&prefs);
        assert!(script.contains("\"repograph.theme\":\"stone\""));
        assert!(script.contains("\"repograph.navigation-width\":\"240\""));
        assert!(script.contains("window.location.hostname === '127.0.0.1'"));
        assert!(script.contains("desktop_set_pref"));
        assert!(script.contains("desktop_set_last_hash"));
    }
}
