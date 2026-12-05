(() => {
  let saved;
  try { saved = localStorage.getItem('repograph.theme'); } catch {}
  document.documentElement.dataset.theme = saved === 'paper' || saved === 'stone'
    ? saved : matchMedia('(prefers-color-scheme: dark)').matches ? 'stone' : 'paper';
})();
