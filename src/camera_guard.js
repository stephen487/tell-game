// src/camera_guard.js — Round 6 item 7: stop the camera stream when the page is hidden, report the return.
// Pure wiring: the caller passes the document, the live signals object and the UI callbacks. No DOM API beyond
// doc.hidden and doc.addEventListener, so it runs in node with a fake document.
// A backgrounded iPhone keeps the stream alive, so the stream is stopped here. A fresh getUserMedia needs a tap,
// so onReturn only reports the return; the UI offers "Tap to resume camera".

export function bindCameraVisibility(doc, { getSig, onPause, onReturn }) {
  const handler = () => {
    if (doc.hidden) {
      const sig = getSig();
      if (!sig) return;
      sig.stop();
      onPause(sig);
    } else {
      onReturn();
    }
  };
  doc.addEventListener('visibilitychange', handler);
  return handler;
}
