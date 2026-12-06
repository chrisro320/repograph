export function spring(name: 'snappy' | 'smooth') {
  const style = getComputedStyle(document.documentElement);
  return { easing: style.getPropertyValue(`--spring-${name}`).trim(), duration: parseFloat(style.getPropertyValue(`--spring-${name}-time`)) };
}

export function slideMotion() {
  const style = getComputedStyle(document.documentElement);
  return { easing: style.getPropertyValue('--slide-easing').trim(), duration: parseFloat(style.getPropertyValue('--slide-time')) };
}

export function reducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
