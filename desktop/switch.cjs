const { availability } = require('./projects.cjs');
const { startServer } = require('./server.cjs');

// Keep the committed page and server alive while the candidate indexes, reads its catalog
// and loads a separate renderer. Only the synchronous present/record step changes projects.
async function switchProject({ binary, store, previous, target, relocated, hash, signal, loadPage, present }) {
  const [issue] = availability(target);
  if (issue) throw new Error(`${issue.label}無法存取：${issue.path}（${issue.detail}）`);
  const server = await startServer(binary, target, signal);
  let page;
  try {
    signal.throwIfAborted();
    const profile = store.profile(target, server.name, relocated, hash);
    page = await loadPage(server, profile, signal);
    signal.throwIfAborted();
    if (!server.alive) throw new Error('新專案的本機服務已結束。');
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
