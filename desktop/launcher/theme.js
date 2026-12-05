const preferredTheme = window.repographLauncher?.theme;
document.documentElement.dataset.theme = preferredTheme === 'paper' || preferredTheme === 'stone'
  ? preferredTheme : matchMedia('(prefers-color-scheme: dark)').matches ? 'stone' : 'paper';
