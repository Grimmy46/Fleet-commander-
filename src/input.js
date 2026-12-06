// Mouse, keyboard and touch. Turns raw input into camera moves and orders.
import { zoomAt, panBy, screenToWorld } from './render/camera.js';

// On a Mac, Control + click is a right-click.
const IS_MAC = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || navigator.userAgent || '');

const DRAG_PX = 5;

export function attachInput(canvas, cam, actions) {
  const pointers = new Map();   // id -> {x, y, startX, startY, button, type, moved}
  let pinch = null;

  const pos = (e) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (!actions.canPlay()) return;
    const p = pos(e);
    const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1;
    // A trackpad pinch arrives as a wheel event with ctrlKey set and small deltas.
    const d = Math.max(-600, Math.min(600, e.deltaY * unit * (e.ctrlKey ? 6 : 1)));
    zoomAt(cam, Math.exp(d * 0.0016), p.x, p.y);
    actions.onZoom();
  }, { passive: false });

  canvas.addEventListener('pointerdown', (e) => {
    if (!actions.canPlay()) return;
    const p = pos(e);
    pointers.set(e.pointerId, { ...p, startX: p.x, startY: p.y, button: IS_MAC && e.button === 0 && e.ctrlKey ? 2 : e.button, type: e.pointerType, moved: false, shift: e.shiftKey });
    try { canvas.setPointerCapture(e.pointerId); } catch { /* synthetic events have no capture */ }
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y) };
      a.moved = b.moved = true;
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    const p = pos(e);
    actions.onCursor(p, e.pointerType);
    const ptr = pointers.get(e.pointerId);
    if (!ptr) return;
    const dx = p.x - ptr.x, dy = p.y - ptr.y;
    if (pointers.size === 2 && pinch) {
      ptr.x = p.x; ptr.y = p.y;
      const [a, b] = [...pointers.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (dist > 10 && pinch.dist > 10) {
        zoomAt(cam, pinch.dist / dist, (a.x + b.x) / 2, (a.y + b.y) / 2);
        actions.onZoom();
      }
      pinch.dist = dist;
      return;
    }
    if (!ptr.moved && Math.hypot(p.x - ptr.startX, p.y - ptr.startY) > DRAG_PX) ptr.moved = true;
    // Left mouse button or one finger drags the map.
    if (ptr.moved && (ptr.button === 0 || ptr.type !== 'mouse')) {
      panBy(cam, dx, dy);
      canvas.classList.add('grab');
      actions.onPan();
    }
    ptr.x = p.x; ptr.y = p.y;
  });

  const release = (e) => {
    const ptr = pointers.get(e.pointerId);
    if (!ptr) return;
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
    canvas.classList.remove('grab');
    if (e.type !== 'pointerup' || ptr.moved) return;
    // A right-click, or a tap on a touch screen, sets the course.
    if (ptr.button === 2 || ptr.type === 'touch') {
      // On a missile: a tap locks it, a right-click drops the lock.
      if (actions.onTarget(ptr.x, ptr.y, ptr.type === 'touch')) return;
      const w = screenToWorld(cam, ptr.x, ptr.y);
      actions.orderMove(w.x, w.y, e.shiftKey || ptr.shift);
    }
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('pointerleave', () => actions.onCursor(null));

  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (!actions.canPlay()) {
      if (k === 'Enter' || (k === ' ' && !actions.isOver())) { e.preventDefault(); actions.start(); }
      return;
    }
    if (e.repeat && !['w', 's', '+', '-', '='].includes(k)) return;
    switch (k) {
      case 'w': case '+': case '=': actions.changeSpeed(5); break;
      case 's': case '-': actions.changeSpeed(-5); break;
      case 'x': actions.stop(); break;
      case '1': actions.setTimeScale(1); break;
      case '2': actions.setTimeScale(5); break;
      case '3': actions.setTimeScale(20); break;
      case '4': actions.setTimeScale(120); break;
      case 'p': actions.togglePause(); break;
      case 'f': actions.toggleFollow(); break;
      case 'h': case '?': actions.toggleHelp(); break;
      case 'Escape': actions.closeHelp(); break;
      case 'Home': actions.regionView(); break;
      case ' ': actions.fire(); break;
      case 'c': actions.clearLocks(); break;
      case 'm': actions.toggleMute(); break;
      case 'Tab': case 'q': e.preventDefault(); actions.cycleWeapon(); break;
      case 'n': actions.skipAhead(); break;
      default: return;
    }
    e.preventDefault();
  });
}
