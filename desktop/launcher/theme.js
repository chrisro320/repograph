const preferredTheme = window.repographLauncher?.theme;
document.documentElement.lang = window.repographLauncher?.locale || 'en';
document.documentElement.dataset.platform = window.repographWindow?.state?.platform || '';
document.documentElement.dataset.theme = preferredTheme === 'paper' || preferredTheme === 'stone'
  ? preferredTheme : matchMedia('(prefers-color-scheme: dark)').matches ? 'stone' : 'paper';
