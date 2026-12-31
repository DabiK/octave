// Une connexion par worker. Sa réponse HTTP ne permet que l'adresse du moteur choisi.
// L'adresse authentifiée arrive ensuite par message privé, jamais dans l'URL du script.
// Les paquets de relecture bornent les allers-retours sans retarder le direct.
export const ENGINE_WORKER = `
let socket;
let batch = [], timer;
function flush() {
  clearTimeout(timer);
  if (batch.length) postMessage(batch);
  batch = [];
}
self.onmessage = ({ data }) => {
  if (socket) { socket.send(data); return; }
  const url = new URL(data);
  url.searchParams.set("replay", "jsonl");
  socket = new WebSocket(url);
  socket.onopen = () => postMessage("open");
  socket.onmessage = event => {
    for (const text of event.data.split("\\n")) {
      batch.push(text);
      if (batch.length === 64) flush();
      else if (batch.length === 1) timer = setTimeout(flush, 0);
    }
  };
  socket.onclose = () => { flush(); postMessage("close"); };
};
`;
