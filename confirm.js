(() => {
  // --- Custom dark bottom-sheet confirm (replaces browser confirm()) ---
  // Usage: const ok = await confirmSheet("Delete this message?")
  // Resolves true when Delete is tapped, false on Cancel, outside tap, or Escape.
  const STYLE_ID = "confirm-sheet-style";
  const CSS = `
    .cs-backdrop{position:fixed;inset:0;z-index:60;display:flex;align-items:flex-end;justify-content:center;background:rgba(0,0,0,.55);-webkit-backdrop-filter:saturate(120%) blur(4px);backdrop-filter:saturate(120%) blur(4px);opacity:0;transition:opacity .18s ease}
    .cs-backdrop.open{opacity:1}
    .cs-sheet{width:100%;max-width:520px;background:var(--paper2);border:1px solid var(--line2);border-bottom:0;border-radius:18px 18px 0 0;padding:18px 16px calc(16px + env(safe-area-inset-bottom));box-shadow:0 -18px 50px rgba(0,0,0,.35);transform:translateY(100%);transition:transform .22s cubic-bezier(.32,.72,.28,1)}
    .cs-backdrop.open .cs-sheet{transform:translateY(0)}
    .cs-title{margin:0 0 14px;color:var(--ink);font:700 15px/1.3 var(--body);text-align:center}
    .cs-actions{display:flex;gap:10px}
    .cs-btn{flex:1 1 0;min-height:44px;display:inline-flex;align-items:center;justify-content:center;padding:0 14px;border:1px solid var(--line2);border-radius:12px;background:var(--paper);color:var(--ink);font:700 14px/1 var(--body);white-space:nowrap;cursor:pointer;transition:background .15s,border-color .15s,transform .12s}
    .cs-btn:active{transform:translateY(1px)}
    .cs-btn:focus-visible{outline:2px solid var(--acc);outline-offset:3px}
    .cs-btn-ghost:hover{background:var(--paper2)}
    .cs-btn-danger{background:#d45a4a;border-color:#d45a4a;color:#fff}
    .cs-btn-danger:hover{background:#c74e3e}
  `;

  let active = null; // { backdrop, resolve, onKey, restoreOverflow }

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const s = document.createElement("style");
    s.id = STYLE_ID;
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  function closeActive(result) {
    if (!active) return;
    const { backdrop, resolve, onKey, restoreOverflow } = active;
    active = null;
    document.removeEventListener("keydown", onKey, true);
    restoreOverflow();
    backdrop.classList.remove("open");
    const remove = () => { if (backdrop.parentNode) backdrop.remove(); };
    backdrop.addEventListener("transitionend", remove, { once: true });
    setTimeout(remove, 300); // fallback when transitions are disabled (reduced motion)
    resolve(result);
  }

  window.confirmSheet = function confirmSheet(title) {
    return new Promise(resolve => {
      ensureStyle();
      if (active) {
        // Dismiss a sheet that is already open — remove it right away, no fade.
        const prev = active.backdrop;
        closeActive(false);
        if (prev.parentNode) prev.remove();
      }

      const backdrop = document.createElement("div");
      backdrop.className = "cs-backdrop";

      const sheet = document.createElement("div");
      sheet.className = "cs-sheet";
      sheet.setAttribute("role", "dialog");
      sheet.setAttribute("aria-modal", "true");

      const titleEl = document.createElement("div");
      titleEl.className = "cs-title";
      titleEl.id = "cs-title-" + Date.now();
      titleEl.textContent = title || "Delete this message?";
      sheet.setAttribute("aria-labelledby", titleEl.id);

      const actions = document.createElement("div");
      actions.className = "cs-actions";

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "cs-btn cs-btn-ghost";
      cancelBtn.textContent = "Cancel";

      const deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.className = "cs-btn cs-btn-danger";
      deleteBtn.textContent = "Delete";

      actions.appendChild(cancelBtn);
      actions.appendChild(deleteBtn);
      sheet.appendChild(titleEl);
      sheet.appendChild(actions);
      backdrop.appendChild(sheet);
      document.body.appendChild(backdrop);

      const prevOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";

      const onKey = e => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          closeActive(false);
        }
      };
      document.addEventListener("keydown", onKey, true);

      // Tap outside the sheet cancels (pointerdown on the backdrop only, so a
      // drag that starts inside the sheet can never cancel by accident).
      backdrop.addEventListener("pointerdown", e => {
        if (e.target === backdrop) closeActive(false);
      });

      cancelBtn.addEventListener("click", () => closeActive(false));
      deleteBtn.addEventListener("click", () => closeActive(true));

      active = {
        backdrop,
        resolve,
        onKey,
        restoreOverflow: () => { document.body.style.overflow = prevOverflow; },
      };

      // Slide in, then focus Cancel so a stray Enter/Space can't confirm a delete.
      void backdrop.offsetWidth; // force reflow so the transition runs
      backdrop.classList.add("open");
      cancelBtn.focus({ preventScroll: true });
    });
  };
})();