(() => {
  'use strict';
  const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const spring = 'linear(0, .14 8%, .48 20%, .79 34%, .97 48%, 1.025 62%, 1.012 80%, 1)';
  const dragAnimations = new WeakMap();
  let generation = 0;
  function visibleRows(list, margin = 0, includeGroups = false) {
    const bounds = list.getBoundingClientRect();
    if (bounds.bottom <= 0 || bounds.top >= innerHeight || bounds.right <= 0 || bounds.left >= innerWidth) return [];
    const top = list.scrollTop + Math.max(0, -bounds.top) - margin;
    const bottom = list.scrollTop + Math.min(list.clientHeight, innerHeight - bounds.top) + margin;
    const children = list.children;
    let low = 0, high = children.length;
    while (low < high) {
      const mid = (low + high) >> 1, child = children[mid];
      if (child.offsetTop + child.offsetHeight < top) low = mid + 1;
      else high = mid;
    }
    const rows = [];
    for (let index = low; index < children.length; index++) {
      const child = children[index];
      if (child.offsetTop > bottom) break;
      if (child.classList.contains('entry') || includeGroups && child.classList.contains('list-section')) rows.push(child);
    }
    return rows;
  }
  function optimizeSortable(sortable) {
    const capture = sortable.captureAnimationState;
    const animateAll = sortable.animateAll;
    let pending = [];
    sortable.captureAnimationState = function () {
      const duration = this.options.animation;
      this.options.animation = 0;
      capture.call(this);
      this.options.animation = duration;
      if (!duration) return;
      const margin = Sortable.dragged?.getBoundingClientRect().height || 0;
      for (const child of visibleRows(this.el, margin)) {
        if (child === Sortable.ghost || child === Sortable.dragged || getComputedStyle(child).display === 'none') continue;
        const rect = child.getBoundingClientRect();
        const from = { ...rect.toJSON() };
        if (child.thisAnimationDuration) {
          const transform = new DOMMatrixReadOnly(getComputedStyle(child).transform);
          from.top -= transform.f; from.left -= transform.e;
        }
        child.fromRect = from;
        this.addAnimationState({ target: child, rect });
      }
    };
    sortable.animate = (...args) => pending.push(args);
    sortable.animateAll = function (callback) {
      animateAll.call(this, callback);
      if (!pending.length) return;
      const bounds = this.el.getBoundingClientRect();
      const scaleX = bounds.width / this.el.offsetWidth || 1, scaleY = bounds.height / this.el.offsetHeight || 1;
      for (const [target, current, destination, duration] of pending) {
        dragAnimations.get(target)?.cancel(); clearTimeout(target.animated);
        const x = (current.left - destination.left) / scaleX, y = (current.top - destination.top) / scaleY;
        target.animatingX = Boolean(x); target.animatingY = Boolean(y);
        const animation = target.animate([{ transform: `translate3d(${x}px,${y}px,0)` }, { transform: 'translate3d(0,0,0)' }], { duration: reduced() ? 0 : duration, easing: this.options.easing, fill: 'both' });
        dragAnimations.set(target, animation);
        target.animated = setTimeout(() => {
          animation.cancel(); dragAnimations.delete(target);
          target.animated = false; target.animatingX = false; target.animatingY = false;
        }, duration);
      }
      pending = [];
    };
  }
  function capture() {
    const rows = new Map();
    const lists = new Map([...document.querySelectorAll('.list-area')].map(el => [el, el.getBoundingClientRect()]));
    [...lists.keys()].flatMap(list => visibleRows(list, 0, true)).forEach(el => {
      const rect = el.getBoundingClientRect(), list = lists.get(el.parentElement);
      if (rect.bottom <= Math.max(0, list?.top || 0) || rect.top >= Math.min(innerHeight, list?.bottom || innerHeight) || rect.right <= 0 || rect.left >= innerWidth) return;
      rows.set(el.dataset.key, { rect, side: el.dataset.side, visible: true, checked: el.querySelector('.entry-check')?.getAttribute('aria-checked'), mergeChecked: el.querySelector('.tray-checkbox')?.checked, clone: el.cloneNode(true) });
    });
    const scrolls = [...document.querySelectorAll('.list-area')].map(el => [el.id, el.scrollTop]);
    const labels = new Map([...document.querySelectorAll('.count,#match-summary,#save-status,#replay-summary,#activity')].map(el => [el.id, el.textContent]));
    return { rows, scrolls, labels };
  }
  function play(before, { skipTransfer = false } = {}) {
    generation++;
    const current = generation;
    const mobile = matchMedia('(max-width:820px)').matches;
    document.querySelectorAll('.transfer-ghost,.motion-exit:not(.phone-fade)').forEach(el => el.remove());
    before.scrolls.forEach(([id, top]) => { const el = document.getElementById(id); if (el) el.scrollTop = top; });
    if (reduced()) return;
    const existing = new Map([...before.rows.keys()].map(key => [key, document.querySelector(`.list-area > [data-key="${CSS.escape(key)}"]`)]));
    if (!skipTransfer && !mobile) [...existing.values()].filter(el => el && before.rows.get(el.dataset.key).side !== el.dataset.side).forEach(el => el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' }));
    const lists = new Map([...document.querySelectorAll('.list-area')].map(el => [el, el.getBoundingClientRect()]));
    const rows = [...lists.keys()].flatMap(list => visibleRows(list, 0, true));
    const positions = rows.map(el => {
      const rect = el.getBoundingClientRect(), list = lists.get(el.parentElement);
      return { el, rect, shown: rect.bottom > Math.max(0, list?.top || 0) && rect.top < Math.min(innerHeight, list?.bottom || innerHeight) && rect.right > 0 && rect.left < innerWidth };
    });
    before.rows.forEach((old,key) => {
      const target=existing.get(key);
      if (!old.visible || target && (!mobile || old.side===target.dataset.side)) return;
      if(mobile){
        const bounds=lists.get(document.getElementById(old.side+'-list'));
        if(!bounds||!bounds.height)return;
        const layer=document.createElement('div');
        layer.className='motion-exit phone-fade';
        layer.inert=true;
        layer.setAttribute('aria-hidden','true');
        Object.assign(layer.style,{position:'fixed',left:old.rect.left+'px',top:old.rect.top+'px',
          width:old.rect.width+'px',height:old.rect.height+'px',padding:'0',minHeight:'0',overflow:'hidden',
          clipPath:'inset('+Math.max(0,bounds.top-old.rect.top)+'px 0 '+Math.max(0,old.rect.bottom-bounds.bottom)+'px 0)',
          zIndex:'4',pointerEvents:'none'});
        old.clone.removeAttribute('data-key');
        layer.append(old.clone);
        document.body.append(layer);
        layer.animate([{opacity:1},{opacity:0}],{duration:185,easing:'ease-out',fill:'forwards'}).finished.then(()=>layer.remove(),()=>layer.remove());
        return;
      }
      const ghost = old.clone; ghost.classList.add('motion-exit'); ghost.removeAttribute('data-key'); ghost.setAttribute('aria-hidden', 'true');
      Object.assign(ghost.style, { position: 'fixed', left: `${old.rect.left}px`, top: `${old.rect.top}px`, width: `${old.rect.width}px`, height: `${old.rect.height}px`, margin: '0', zIndex: '20', pointerEvents: 'none' });
      document.body.append(ghost);
      ghost.animate([{ opacity: .8, transform: 'scale(1)' }, { opacity: 0, transform: 'translateY(-5px) scale(.985)' }], { duration: 170, easing: 'ease-out', fill: 'forwards' }).finished.then(() => ghost.remove()).catch(() => ghost.remove());
    });
    for (const { el, rect, shown } of positions) {
      const old = before.rows.get(el.dataset.key);
      if (!shown && !old?.visible) continue;
      const merge = el.querySelector('.tray-checkbox');
      if (merge && old && old.mergeChecked !== merge.checked) merge.animate([{ opacity: old.mergeChecked ? 1 : 0, transform: `translateY(-1px) rotate(-45deg) scale(${old.mergeChecked ? 1 : .6})` }, { opacity: merge.checked ? 1 : 0, transform: `translateY(-1px) rotate(-45deg) scale(${merge.checked ? 1 : .6})` }], { duration: 250, easing: spring, pseudoElement: '::before' });
      const toggle = el.querySelector('.entry-check');
      if (toggle && old?.checked && old.checked !== toggle.getAttribute('aria-checked')) {
        const distance = matchMedia('(max-width:820px)').matches ? 16 : 12;
        toggle.animate([{ transform: `translateX(${old.checked === 'true' ? distance : 0}px)` }, { transform: `translateX(${toggle.getAttribute('aria-checked') === 'true' ? distance : 0}px)` }], { duration: 340, easing: spring, pseudoElement: '::before' });
      }
      if (old && old.side !== el.dataset.side && !skipTransfer) {
        if(mobile){
          if(shown)el.animate([{opacity:0},{opacity:1}],{duration:180,easing:'ease-out'});
          continue;
        }
        const ghost = old.clone;
        ghost.classList.add('transfer-ghost'); ghost.removeAttribute('data-key'); ghost.setAttribute('aria-hidden', 'true');
        Object.assign(ghost.style, { position: 'fixed', left: `${old.rect.left}px`, top: `${old.rect.top}px`, width: `${old.rect.width}px`, height: `${old.rect.height}px`, margin: '0', zIndex: '1000', pointerEvents: 'none', transformOrigin: '0 0' });
        document.body.append(ghost);
        const dx = rect.left - old.rect.left, dy = rect.top - old.rect.top, sx = rect.width / old.rect.width, sy = rect.height / old.rect.height;
        const animation = ghost.animate([
          { transform: 'translate(0,0) scale(1)', opacity: 1, filter: 'blur(0px)', offset: 0 },
          { transform: `translate(${dx * .4}px,${dy * .35 - 18}px) scale(${.9 + sx * .1},.94)`, opacity: .95, filter: 'blur(.4px)', offset: .38 },
          { transform: `translate(${dx}px,${dy}px) scale(${sx},${sy})`, opacity: .82, filter: 'blur(0px)', offset: .86 },
          { transform: `translate(${dx}px,${dy}px) scale(${sx},${sy})`, opacity: 0, offset: 1 }
        ], { duration: 520, easing: 'cubic-bezier(.22,.75,.18,1)', fill: 'forwards' });
        animation.finished.then(() => ghost.remove()).catch(() => ghost.remove());
        el.animate([{ opacity: 0, transform: 'scale(.96)' }, { opacity: 1, transform: 'scale(1)' }], { delay: 350, duration: 240, easing: spring, fill: 'backwards' });
        el.closest('.panel').animate([{ boxShadow: 'inset 0 0 0 1px rgba(193,116,143,.05)' }, { boxShadow: 'inset 0 0 0 2px rgba(193,116,143,.3)' }, { boxShadow: 'inset 0 0 0 1px rgba(193,116,143,.05)' }], { delay: 320, duration: 500 });
      } else if (old && old.visible && shown) {
        const dx = old.rect.left - rect.left, dy = old.rect.top - rect.top;
        if (Math.abs(dx) + Math.abs(dy) > 1) el.animate([{ transform: `translate(${dx}px,${dy}px)` }, { transform: 'translate(0,0)' }], { duration: 380, easing: spring });
      } else if (!old) el.animate([{ opacity: 0, transform: 'translateY(12px) scale(.97)' }, { opacity: 1, transform: 'none' }], { duration: 320, easing: spring });
    }
    before.labels.forEach((text, id) => {
      const el = document.getElementById(id);
      if (el && el.textContent !== text && current === generation) el.animate([{ opacity: .3, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { duration: 250, easing: spring });
    });
  }
  document.addEventListener('pointermove', event => {
    if (document.body.classList.contains('is-dragging')) return;
    const button = event.target.closest('.button,.icon-button,.entry-name');
    if (!button) return;
    const rect = button.getBoundingClientRect();
    button.style.setProperty('--pointer-x', `${event.clientX - rect.left}px`);
    button.style.setProperty('--pointer-y', `${event.clientY - rect.top}px`);
  }, { passive: true });
  document.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (button?.classList.contains('section-toggle')) return;
    if (button && !button.disabled && !reduced()) button.animate([{ scale: '.96' }, { scale: '1.025', offset: .65 }, { scale: '1' }], { duration: 280, easing: spring });
  }, true);
  window.PresetMotion = { capture, play, spring, optimizeSortable, visibleRows };
})();
