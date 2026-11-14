export function toast(message) {
  console.info('[building-picker]', message);
  let box = document.getElementById('building-picker-toast');
  if (!box) {
    box = document.createElement('div');
    box.id = 'building-picker-toast';
    box.style.cssText =
      'position:fixed;left:50%;bottom:48px;transform:translateX(-50%);z-index:99999;' +
      'padding:8px 14px;border-radius:6px;background:#222;color:#fff;font:14px sans-serif;' +
      'max-width:80vw;text-align:center;pointer-events:none;opacity:0;transition:opacity 0.2s;';
    document.body.appendChild(box);
  }
  box.textContent = message;
  box.style.opacity = '1';
  clearTimeout(box._hideTimer);
  box._hideTimer = setTimeout(() => {
    box.style.opacity = '0';
  }, 4500);
}
