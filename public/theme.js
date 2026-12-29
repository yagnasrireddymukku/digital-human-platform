// Loaded before first paint so the chosen theme never flashes.
let theme = null;
try { theme = localStorage.getItem('theme'); } catch { /* storage blocked */ }
document.documentElement.dataset.theme = theme === 'dark' ? 'dark' : 'light';
