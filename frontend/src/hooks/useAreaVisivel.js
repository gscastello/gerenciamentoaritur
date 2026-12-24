// src/hooks/useAreaVisivel.js
//
// A área que sobra acima do teclado. No iPhone o teclado cobre o que está preso embaixo; a altura
// visível (visualViewport) mantém o campo sempre à vista. Usado pela folha do Assistente e pela tela Arion.

import { useEffect, useState } from "react";

export function useAreaVisivel() {
  const [area, setArea] = useState(null);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return undefined;
    const medir = () => {
      const comTeclado = window.innerHeight - vv.height > 120;
      setArea({ altura: vv.height, topo: vv.offsetTop, comTeclado });
    };
    medir();
    vv.addEventListener("resize", medir);
    vv.addEventListener("scroll", medir);
    return () => {
      vv.removeEventListener("resize", medir);
      vv.removeEventListener("scroll", medir);
    };
  }, []);
  return area;
}
