(() => {
  // --- Gold owner badge (next to ADMIN badge) ---
  const ownerStyle = document.createElement('style');
  ownerStyle.textContent = `
    .owner-badge{
      background:#ffbf69;
      color:#111;
      margin-left:4px;
      padding:0 6px;
      border-radius:999px;
      font:700 9.5px/1.1 var(--body);
      display:inline-flex;
      align-items:center;
    }
    .owner-badge svg{
      width:10px;height:10px;margin-right:2px;
      fill:#fff;vertical-align:middle;
    }
  `;
  document.head.appendChild(ownerStyle);

  // Check if current user is the site admin
  const ADMIN_EMAIL = 'itzmangalol.official@gmail.com';
  const isAdmin = () => {
    const g = window.gUser;
    return !!(g && String(g.email||'').toLowerCase()===ADMIN_EMAIL.toLowerCase());
  };

  // --- Spoiler/censored reader: ||text|| toggle ---
  const spoilerStyle = document.createElement('style');
  spoilerStyle.textContent = `
    .spoiler{background:#777;border-radius:3px;cursor:pointer}
    .spoiler span{visibility:hidden}
    .spoiler.shown{background:#333}
    .spoiler.shown span{visibility:visible}`;
  document.head.appendChild(spoilerStyle);

  function applySpoilers() {
    document.querySelectorAll('.bd-chat-list').forEach(list => {
      const walker = document.createTreeWalker(list, NodeFilter.SHOW_TEXT);
      const nodes = [];
      while (walker.nextNode()) nodes.push(walker.currentNode);
      nodes.forEach(node => {
        const parts = node.nodeValue.split(/\|\|(.+?)\|\|/);
        if (parts.length < 2) return;
        node.replaceWith(...parts.map((part, i) => {
          if (i % 2 === 0) return part;
          const box = document.createElement('span');
          const inner = document.createElement('span');
          box.className = 'spoiler';
          inner.textContent = part;
          box.appendChild(inner);
          return box;
        }));
      });
    });
  }

  function applyOwnerBadge() {
    const badges = document.querySelectorAll('.bd-badge');
    badges.forEach(badge => {
      if (badge.textContent.trim() !== 'Admin') return;
      if (!isAdmin()) return;
      if (badge.parentElement.querySelector('.owner-badge')) return;
      const owner = document.createElement('span');
      owner.className = 'owner-badge';
      owner.title = 'Owner account';
      owner.innerHTML = 'OWNER';
      const parent = badge.parentElement;
      if (parent && parent.classList.contains('bd-msg-head')) {
        parent.insertBefore(owner, badge.nextSibling);
      } else if (parent && parent.classList.contains('bd-ann-top')) {
        parent.insertBefore(owner, badge.nextSibling);
      } else {
        badge.parentElement.insertBefore(owner, badge.nextSibling);
      }
    });
  }

  // Run both applicators
  applySpoilers();
  applyOwnerBadge();

  // Re-apply on DOM changes
  new MutationObserver(() => {
    applySpoilers();
    applyOwnerBadge();
  })
  .observe(document.body, { childList: true, subtree: true });

  // Click-to-reveal for spoilers
  document.addEventListener('click', e => {
    e.target.closest('.spoiler')?.classList.add('shown');
  });
})();