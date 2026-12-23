// Tela de Pedido aberta por cima de qualquer tela (pendência, Agenda). `useAbrirPedido()` devolve
// null para quem não pode abrir, e o botão some.
import { Suspense, createContext, lazy, useCallback, useContext, useRef, useState } from "react";
import { Presence, Skeleton } from "../../ui/motion/index.js";

const PedidoScreen = lazy(() => import("./PedidoScreen.jsx"));
const AbrirContexto = createContext(null);

export function PedidoProvider({ pode, trips, children }) {
  const [alvo, setAlvo] = useState(null);
  // o alvo fica até o fim da animação de saída
  const ultimo = useRef(null);
  if (alvo) ultimo.current = alvo;
  const fechar = useCallback(() => setAlvo(null), []);
  return (
    <AbrirContexto.Provider value={pode ? setAlvo : null}>
      {children}
      <Presence when={!!alvo} duration={240}>
        {(estado) => (
          <Suspense
            fallback={
              <div className="fixed inset-0 z-40 p-4" style={{ background: "var(--at-panel)" }}>
                <Skeleton height={220} rounded={12} />
              </div>
            }
          >
            <PedidoScreen
              alvo={ultimo.current}
              trips={trips}
              visivel={estado === "entered"}
              onFechar={fechar}
            />
          </Suspense>
        )}
      </Presence>
    </AbrirContexto.Provider>
  );
}

export const useAbrirPedido = () => useContext(AbrirContexto);
