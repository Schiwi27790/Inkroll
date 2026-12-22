(() => {
  // --- Gold owner badge (replaces ADMIN badge) ---
  // Identifies the account by email, never by display name.
  // This means nobody can copy the badge by renaming their nickname to "Schiwi".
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

  // Check if current user is the site admin (by email only)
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

  // Replace Admin badge with Owner badge (only for the owner account)
  const applyOwnerBadge = () => {
    // Find all .bd-badge elements that say "Admin"
    const badges = document.querySelectorAll('.bd-badge');
    badges.forEach(badge => {
      if (badge.textContent.trim() !== 'Admin') return;
      // Only show Owner badge for the admin account
      if (!isAdmin()) return;
      // Don't double-replace if Owner already present
      if (badge.parentElement.querySelector('.owner-badge')) return;

      // Remove the existing "Admin" badge span
      const parent = badge.parentElement;
      if (parent) {
        badge.remove();
      }
      // Create owner badge span (gold background, "OWNER" text)
      const owner = document.createElement('span');
      owner.className = 'owner-badge';
      owner.title = 'Owner account';
      owner.innerHTML = 'OWNER';

      // Insert in the same position where Admin badge was
      // For chat messages: parent is .bd-msg-head
      // For announcements: parent is .bd-ann-top
      if (parent && parent.classList.contains('bd-msg-head')) {
        parent.insertBefore(owner, parent.firstChild);
      } else if (parent && parent.classList.contains('bd-ann-top')) {
        parent.insertBefore(owner, parent.firstChild);
      } else {
        // Fallback: insert at beginning of parent
        if (parent.firstChild) {
          parent.insertBefore(owner, parent.firstChild);
        } else {
          parent.appendChild(owner);
        }
      }
    });
  };

  // Run both applicators
  const waitAndApply = () => {
    applySpoilers();
    applyOwnerBadge();
  };

  // Run immediately for already-rendered content
  waitAndApply();

  // Observe for new content ( MutationObserver )
  const observer = new MutationObserver(waitAndApply)
    .observe(document.body, { childList: true, subtree: true });

  // Click-to-reveal for spoilers
  document.addEventListener('click', e => {
    e.target.closest('.spoiler')?.classList.add('shown');
  });
})();