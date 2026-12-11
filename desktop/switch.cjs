const { availability } = require('./projects.cjs');
const { startServer } = require('./server.cjs');
const { t } = require('./i18n.cjs');

async function switchProject({ binary, bundledExtensions, store, previous, target, relocated, hash, signal, loadPage, present }) {
  const [issue] = availability(target);
  if (issue) throw new Error(issue.message);
  const server = await startServer(binary, target, signal, bundledExtensions);
  let page;
  try {
    signal.throwIfAborted();
    const profile = store.profile(target, server.name, relocated, hash);
    page = await loadPage(server, profile, signal);
    signal.throwIfAborted();
    if (!server.alive) throw new Error(t('switchServerEnded'));
    present({ server, profile, page });
    store.record(profile);
  } catch (err) {
    page?.close();
    await server.stop();
    throw err;
  }
  previous?.page.close();
  await previous?.server.stop();
}

module.exports = { switchProject };
