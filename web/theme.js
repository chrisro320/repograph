(() => {
  let saved, accent;
  try {
    saved = localStorage.getItem('repograph.theme');
    accent = localStorage.getItem('repograph.accent');
  } catch {}
  document.documentElement.dataset.accent = ['glacier', 'emerald', 'lavender', 'amber', 'silver'].includes(accent) ? accent : 'coral';
  document.documentElement.dataset.theme = saved === 'paper' || saved === 'stone'
    ? saved : matchMedia('(prefers-color-scheme: dark)').matches ? 'stone' : 'paper';
})();
