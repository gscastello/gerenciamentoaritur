// Notificação no celular (issue #570): importado pelo service worker do PWA (vite.config.js,
// workbox.importScripts). O conteúdo vem da Edge Function notificar-celular.
self.addEventListener("push", (event) => {
  let d = {};
  try {
    d = event.data ? event.data.json() : {};
  } catch {
    d = { body: event.data ? event.data.text() : "" };
  }
  event.waitUntil(
    // título vazio de propósito (#578): o celular já mostra o nome do app; o texto quebra linha
    self.registration.showNotification(d.title ?? "AriTur", {
      body: d.body || "",
      tag: d.tag,
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      data: { url: d.url || "/" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = event.notification.data?.url || "/";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((abertas) => {
      const janela = abertas.find((c) => "focus" in c);
      return janela ? janela.focus() : self.clients.openWindow(url);
    }),
  );
});
