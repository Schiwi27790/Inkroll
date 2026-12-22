(() => {
  // Gold owner badge style (added via CSS inline for minimal DOM disruption)
  const style = document.createElement('style');
  style.textContent = `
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
  document.head.appendChild(style);

  // Check if current user is the site admin
  const ADMIN_EMAIL = 'itzmangalol.official@gmail.com';
  const isAdmin = () => {
    const g = window.gUser;
    return !!(g && String(g.email||'').toLowerCase()===ADMIN_EMAIL.toLowerCase());
  };

  // Wait for chat/announcements to render, then apply owner badges
  const waitAndApply = () => {
    // Find all .bd-badge elements that say "Admin"
    const badges = document.querySelectorAll('.bd-badge');
    badges.forEach(badge => {
      if (badge.textContent.trim() !== 'Admin') return;

      // Only add OWNER badge if current user is the admin
      if (!isAdmin()) return;

      // Don't double-append if OWNER already present
      if (badge.parentElement.querySelector('.owner-badge')) return;

      // Create owner badge span
      const owner = document.createElement('span');
      owner.className = 'owner-badge';
      owner.title = 'Owner account';
      owner.innerHTML = 'OWNER';

      // Insert after the Admin badge within its parent
      const parent = badge.parentElement;
      if (parent && parent.classList.contains('bd-msg-head')) {
        // For chat messages: insert after badge within msg-head
        parent.insertBefore(owner, badge.nextSibling);
      } else if (parent && parent.classList.contains('bd-ann-top')) {
        // For announcements: insert after badge within ann-top
        parent.insertBefore(owner, badge.nextSibling);
      } else {
        // Fallback: just append after badge
        badge.parentElement.insertBefore(owner, badge.nextSibling);
      }
    });
  };

  // Run immediately for already-rendered content
  waitAndApply();

  // Observe for new content ( MutationObserver )
  const observer = new MutationObserver(() => {
    // Debounce: run once per tick
    waitAndApply();
  });

  // Observe body for child changes (covers re-renders from loadBoard)
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: false,
    characterData: false
  });
})();