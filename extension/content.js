(() => {
  if (globalThis.__agyChromeBridgeLoaded) return;
  globalThis.__agyChromeBridgeLoaded = true;

  const refMap = new Map();
  let nextRefNum = 1;

  // --- Accidental Input Lock (blocks real user events, allows agent synthetic events) ---
  const LOCK_EVENTS = [
    'pointerdown',
    'pointerup',
    'mousedown',
    'mouseup',
    'click',
    'dblclick',
    'contextmenu',
    'wheel',
    'touchstart',
    'touchmove',
    'keydown',
    'keyup',
    'keypress',
    'beforeinput',
    'paste',
  ];
  let isTabLocked = false;

  function blockUserInput(e) {
    if (!isTabLocked) return;
    if (!e.isTrusted) return; // Always allow agent synthetic events
    if (e.target && typeof e.target.closest === 'function' && e.target.closest('#__agy_lock_banner')) {
      return; // Allow clicking the Unlock button
    }
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
  }

  function renderLockUi(locked) {
    const existingBorder = document.getElementById('__agy_lock_border');
    const existingBanner = document.getElementById('__agy_lock_banner');
    if (!locked) {
      existingBorder?.remove();
      existingBanner?.remove();
      return;
    }
    if (!existingBorder) {
      const border = document.createElement('div');
      border.id = '__agy_lock_border';
      border.style.cssText =
        'position:fixed;inset:0;pointer-events:none;z-index:2147483646;' +
        'box-shadow:inset 0 0 0 3px rgba(147,51,234,0.75);';
      (document.documentElement || document.body).appendChild(border);
    }
    if (!existingBanner) {
      const banner = document.createElement('div');
      banner.id = '__agy_lock_banner';
      banner.style.cssText =
        'position:fixed;top:8px;left:50%;transform:translateX(-50%);z-index:2147483647;' +
        'display:flex;align-items:center;gap:8px;padding:4px 10px;border-radius:999px;' +
        'background:rgba(17,24,39,0.92);color:#f3f4f6;border:1px solid rgba(168,85,247,0.8);' +
        'font:600 12px/1.2 system-ui,-apple-system,sans-serif;box-shadow:0 4px 12px rgba(0,0,0,0.35);';
      const label = document.createElement('span');
      label.textContent = 'Antigravity locked (input blocked)';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = 'Unlock';
      btn.style.cssText =
        'background:#9333ea;color:#fff;border:none;border-radius:999px;padding:2px 8px;' +
        'font:600 11px/1.3 system-ui,-apple-system,sans-serif;cursor:pointer;';
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        setTabLock(false);
      });
      banner.appendChild(label);
      banner.appendChild(btn);
      (document.documentElement || document.body).appendChild(banner);
    }
  }

  function setTabLock(locked) {
    const next = Boolean(locked);
    if (next && !isTabLocked) {
      for (const evt of LOCK_EVENTS) {
        window.addEventListener(evt, blockUserInput, true);
      }
    } else if (!next && isTabLocked) {
      for (const evt of LOCK_EVENTS) {
        window.removeEventListener(evt, blockUserInput, true);
      }
    }
    isTabLocked = next;
    renderLockUi(next);
    return { ok: true, locked: isTabLocked };
  }

  const INTERACTIVE_SELECTOR = [
    'a[href]',
    'button',
    'input',
    'textarea',
    'select',
    '[role="button"]',
    '[role="link"]',
    '[role="textbox"]',
    '[role="checkbox"]',
    '[role="tab"]',
    '[contenteditable="true"]',
    'summary',
  ].join(',');

  function isVisible(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    // Always keep file inputs visible in snapshots even if styled as sr-only/hidden
    if (el.tagName === 'INPUT' && el.type === 'file') return true;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function assignRef(el) {
    const existing = el.getAttribute('data-agy-ref');
    if (existing && refMap.get(existing) === el) return existing;
    const ref = `e${nextRefNum++}`;
    el.setAttribute('data-agy-ref', ref);
    refMap.set(ref, el);
    return ref;
  }

  function resolveElement({ ref, selector }) {
    if (ref) {
      const fromMap = refMap.get(ref);
      if (fromMap && fromMap.isConnected) return fromMap;
      const byAttr = document.querySelector(`[data-agy-ref="${CSS.escape(ref)}"]`);
      if (byAttr) {
        refMap.set(ref, byAttr);
        return byAttr;
      }
      throw new Error(`Element ref "${ref}" not found — run snapshot again`);
    }
    if (selector) {
      const el = document.querySelector(selector);
      if (!el) throw new Error(`No element matched selector "${selector}"`);
      return el;
    }
    throw new Error('Provide either ref or selector');
  }

  function buildUniqueSelector(el) {
    if (el.id) return `#${CSS.escape(el.id)}`;
    const ref = el.getAttribute('data-agy-ref');
    if (ref) return `[data-agy-ref="${CSS.escape(ref)}"]`;
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === Node.ELEMENT_NODE && cur !== document.body) {
      let part = cur.tagName.toLowerCase();
      if (cur.id) {
        parts.unshift(`#${CSS.escape(cur.id)}`);
        break;
      }
      const siblings = cur.parentElement
        ? Array.from(cur.parentElement.children).filter(
            (c) => c.tagName === cur.tagName
          )
        : [];
      if (siblings.length > 1) {
        part += `:nth-of-type(${siblings.indexOf(cur) + 1})`;
      }
      parts.unshift(part);
      cur = cur.parentElement;
    }
    return parts.join(' > ');
  }

  function describeElement(el) {
    const ref = assignRef(el);
    const tag = el.tagName.toLowerCase();
    const type = el.getAttribute('type') || undefined;
    const name = el.getAttribute('name') || undefined;
    const id = el.id || undefined;
    const placeholder = el.getAttribute('placeholder') || undefined;
    const ariaLabel = el.getAttribute('aria-label') || undefined;
    const text = (el.innerText || el.value || '').trim().replace(/\s+/g, ' ').slice(0, 120);
    const href = tag === 'a' ? el.getAttribute('href') || undefined : undefined;
    const accept = tag === 'input' && type === 'file' ? el.getAttribute('accept') || undefined : undefined;
    const multiple = tag === 'input' && type === 'file' ? Boolean(el.multiple) : undefined;
    const disabled = Boolean(el.disabled);
    const options =
      tag === 'select'
        ? Array.from(el.options)
            .slice(0, 30)
            .map((o) => ({ value: o.value, label: o.text, selected: o.selected }))
        : undefined;

    return {
      ref,
      tag,
      type,
      id,
      name,
      role: el.getAttribute('role') || undefined,
      ariaLabel,
      placeholder,
      text: text || undefined,
      href,
      accept,
      multiple,
      options,
      disabled: disabled || undefined,
    };
  }

  function setNativeValue(el, value) {
    const proto =
      el.tagName === 'TEXTAREA'
        ? HTMLTextAreaElement.prototype
        : el.tagName === 'SELECT'
          ? HTMLSelectElement.prototype
          : HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
    if (descriptor && descriptor.set) {
      descriptor.set.call(el, value);
    } else {
      el.value = value;
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function base64ToUint8Array(base64) {
    const binary = atob(base64);
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  async function waitForCondition({ selector, text, urlIncludes, timeoutMs = 10000 }) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const selOk = !selector || Boolean(document.querySelector(selector));
      const textOk = !text || (document.body?.innerText || '').includes(text);
      const urlOk = !urlIncludes || location.href.includes(urlIncludes);
      if (selOk && textOk && urlOk) {
        return {
          ok: true,
          url: location.href,
          matched: { selector: selector || null, text: text || null, urlIncludes: urlIncludes || null },
        };
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error(
      `Timed out after ${timeoutMs}ms waiting for ${JSON.stringify({ selector, text, urlIncludes })}`
    );
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    (async () => {
      try {
        switch (message?.type) {
          case 'snapshot': {
            const maxElements = message.maxElements || 150;
            const maxTextChars = message.maxTextChars || 4000;
            const candidates = Array.from(document.querySelectorAll(INTERACTIVE_SELECTOR));
            const elements = [];
            for (const el of candidates) {
              if (elements.length >= maxElements) break;
              if (el.closest?.('#__agy_lock_banner')) continue;
              if (!isVisible(el)) continue;
              elements.push(describeElement(el));
            }
            const pageText = (document.body?.innerText || '')
              .replace(/\s+\n/g, '\n')
              .replace(/\n{3,}/g, '\n\n')
              .trim()
              .slice(0, maxTextChars);
            sendResponse({
              url: location.href,
              title: document.title,
              elementCount: elements.length,
              elements,
              text: pageText,
            });
            break;
          }

          case 'get_selector': {
            const el = resolveElement(message);
            sendResponse({ selector: buildUniqueSelector(el) });
            break;
          }

          case 'click': {
            const el = resolveElement(message);
            el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
            el.focus?.();
            el.click();
            sendResponse({ ok: true, ref: el.getAttribute('data-agy-ref') || undefined });
            break;
          }

          case 'hover': {
            const el = resolveElement(message);
            el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
            const rect = el.getBoundingClientRect();
            const opts = {
              bubbles: true,
              cancelable: true,
              clientX: rect.left + rect.width / 2,
              clientY: rect.top + rect.height / 2,
            };
            el.dispatchEvent(new PointerEvent('pointerover', opts));
            el.dispatchEvent(new PointerEvent('pointerenter', opts));
            el.dispatchEvent(new MouseEvent('mouseover', opts));
            el.dispatchEvent(new MouseEvent('mouseenter', opts));
            el.dispatchEvent(new MouseEvent('mousemove', opts));
            sendResponse({ ok: true, ref: el.getAttribute('data-agy-ref') || undefined });
            break;
          }

          case 'press_key': {
            const target =
              message.ref || message.selector
                ? resolveElement(message)
                : document.activeElement || document.body;
            const key = message.key;
            if (!key) throw new Error('press_key requires a key');
            const evInit = {
              key,
              code: message.code || (key.length === 1 ? `Key${key.toUpperCase()}` : key),
              bubbles: true,
              cancelable: true,
              ctrlKey: Boolean(message.ctrlKey),
              shiftKey: Boolean(message.shiftKey),
              altKey: Boolean(message.altKey),
              metaKey: Boolean(message.metaKey),
            };
            target.dispatchEvent(new KeyboardEvent('keydown', evInit));
            if (key.length === 1) {
              target.dispatchEvent(new KeyboardEvent('keypress', evInit));
            }
            if (key === 'Enter' && target.form) {
              target.form.requestSubmit ? target.form.requestSubmit() : target.form.submit();
            }
            target.dispatchEvent(new KeyboardEvent('keyup', evInit));
            sendResponse({ ok: true, key, targetTag: target.tagName?.toLowerCase() });
            break;
          }

          case 'select_option': {
            const el = resolveElement(message);
            if (el.tagName !== 'SELECT') {
              throw new Error(`Target element is <${el.tagName.toLowerCase()}>, expected <select>`);
            }
            const opts = Array.from(el.options);
            let match = null;
            if (typeof message.value === 'string') {
              match = opts.find((o) => o.value === message.value);
            }
            if (!match && typeof message.label === 'string') {
              match = opts.find((o) => o.text.trim() === message.label.trim());
            }
            if (!match && typeof message.index === 'number') {
              match = opts[message.index] || null;
            }
            if (!match) {
              throw new Error('No matching <option> found in <select>');
            }
            setNativeValue(el, match.value);
            sendResponse({ ok: true, value: match.value, label: match.text });
            break;
          }

          case 'set_lock': {
            sendResponse(setTabLock(message.locked));
            break;
          }

          case 'wait_for': {
            const res = await waitForCondition(message);
            sendResponse(res);
            break;
          }

          case 'paste': {
            const el = resolveElement(message);
            el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
            el.focus?.();
            const text = message.value ?? '';
            const replace = message.replace !== false;
            if (!el.isContentEditable) {
              setNativeValue(el, replace ? text : (el.value ?? '') + text);
              sendResponse({ ok: true, value: el.value });
              break;
            }
            if (replace) {
              document.execCommand('selectAll');
              // Rich editors read the DOM selection on selectionchange, which fires a tick later.
              await new Promise((r) => setTimeout(r, 100));
            }
            const data = new DataTransfer();
            data.setData('text/plain', text);
            const event = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
            el.dispatchEvent(event);
            // A page that handles paste itself cancels the event; a plain contenteditable does not.
            if (!event.defaultPrevented) document.execCommand('insertText', false, text);
            await new Promise((r) => setTimeout(r, 100));
            sendResponse({ ok: true, handledByPage: event.defaultPrevented, value: el.innerText });
            break;
          }

          case 'fill': {
            const el = resolveElement(message);
            el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
            el.focus?.();
            if (el.isContentEditable) {
              el.textContent = message.value ?? '';
              el.dispatchEvent(new InputEvent('input', { bubbles: true, data: message.value ?? '' }));
            } else {
              setNativeValue(el, message.value ?? '');
            }
            if (message.submit) {
              const form = el.closest('form');
              if (form) {
                form.requestSubmit ? form.requestSubmit() : form.submit();
              } else {
                el.dispatchEvent(
                  new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true })
                );
                el.dispatchEvent(
                  new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', bubbles: true })
                );
              }
            }
            sendResponse({ ok: true, value: el.isContentEditable ? el.textContent : el.value });
            break;
          }

          case 'scroll': {
            if (message.ref || message.selector) {
              const el = resolveElement(message);
              if (message.position === 'top') el.scrollTop = 0;
              else if (message.position === 'bottom') el.scrollTop = el.scrollHeight;
              else el.scrollBy({ left: message.deltaX || 0, top: message.deltaY ?? 600, behavior: 'instant' });
              sendResponse({ ok: true, scrollTop: el.scrollTop, scrollHeight: el.scrollHeight });
            } else {
              if (message.position === 'top') window.scrollTo(0, 0);
              else if (message.position === 'bottom') window.scrollTo(0, document.documentElement.scrollHeight);
              else window.scrollBy({ left: message.deltaX || 0, top: message.deltaY ?? 600, behavior: 'instant' });
              sendResponse({
                ok: true,
                scrollY: window.scrollY,
                scrollHeight: document.documentElement.scrollHeight,
              });
            }
            break;
          }

          case 'upload_file': {
            const el = resolveElement(message);
            if (el.tagName !== 'INPUT' || el.type !== 'file') {
              throw new Error(`Target element is <${el.tagName.toLowerCase()} type="${el.type || ''}">, expected <input type="file">`);
            }
            const files = message.files || [];
            if (!files.length) throw new Error('No files provided');

            const dt = new DataTransfer();
            const uploadedNames = [];
            for (const f of files) {
              const bytes = base64ToUint8Array(f.base64);
              const fileObj = new File([bytes], f.name, {
                type: f.mimeType || 'application/octet-stream',
                lastModified: f.lastModified || Date.now(),
              });
              dt.items.add(fileObj);
              uploadedNames.push(`${f.name} (${bytes.length} bytes)`);
            }

            el.files = dt.files;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));

            sendResponse({
              ok: true,
              method: 'dataTransfer',
              fileCount: el.files.length,
              files: uploadedNames,
            });
            break;
          }

          default:
            sendResponse({ ok: false, error: `Unknown content action: ${message?.type}` });
        }
      } catch (err) {
        sendResponse({ ok: false, error: String(err?.message || err) });
      }
    })();
    return true;
  });
})();
