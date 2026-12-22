(() => {
  const css = document.createElement('style');
  css.textContent = `
    .spoiler{background:#777;border-radius:3px;cursor:pointer}
    .spoiler span{visibility:hidden}
    .spoiler.shown{background:#333}
    .spoiler.shown span{visibility:visible}`;
  document.head.appendChild(css);

  function apply() {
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

  new MutationObserver(apply)
    .observe(document.body, { childList: true, subtree: true });
  apply();

  document.addEventListener('click', e => {
    e.target.closest('.spoiler')?.classList.add('shown');
  });
})();