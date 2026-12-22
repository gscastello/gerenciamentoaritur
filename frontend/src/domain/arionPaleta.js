// src/domain/arionPaleta.js
//
// Paleta da tela ARION (issue #841): fundo quase preto aquecido, superfícies grafite-âmbar, âmbar para o que
// acende e laranja só para atenção. Identidade própria da tela; não mexe nas cores `C` do app (tabShared).
// Sem React, sem I/O. O contraste de cada par de uso fica em PARES e é conferido no teste.

export const PALETA = {
  fundo: "#0D0A07",
  superficie: "#18130E",
  superficieAlta: "#221B13",
  borda: "#3B3025",
  bordaCampo: "#7A6A57",
  texto: "#F6EEE2",
  textoSuave: "#BDAF9C",
  ambar: "#FFB020",
  laranja: "#FF7A2F",
  textoSobreAmbar: "#1B1206",
  textoSobreLaranja: "#1B0C04",
  // Só o desenho do personagem (sem requisito de contraste de texto).
  grafiteBaixo: "#14100B",
  grafite: "#2A2219",
  grafiteAlto: "#4A3C2D",
  visor: "#070503",
};

/** Pares de uso real. `minimo`: 4,5 para texto, 3 para ícone, borda de campo e foco. */
export const PARES = [
  { id: "texto-fundo", frente: "texto", fundo: "fundo", minimo: 4.5 },
  { id: "texto-superficie", frente: "texto", fundo: "superficie", minimo: 4.5 },
  { id: "texto-superficie-alta", frente: "texto", fundo: "superficieAlta", minimo: 4.5 },
  { id: "suave-fundo", frente: "textoSuave", fundo: "fundo", minimo: 4.5 },
  { id: "suave-superficie", frente: "textoSuave", fundo: "superficie", minimo: 4.5 },
  { id: "suave-superficie-alta", frente: "textoSuave", fundo: "superficieAlta", minimo: 4.5 },
  { id: "ambar-fundo", frente: "ambar", fundo: "fundo", minimo: 4.5 },
  { id: "ambar-superficie", frente: "ambar", fundo: "superficie", minimo: 4.5 },
  { id: "laranja-fundo", frente: "laranja", fundo: "fundo", minimo: 4.5 },
  { id: "laranja-superficie", frente: "laranja", fundo: "superficie", minimo: 4.5 },
  { id: "botao-ambar", frente: "textoSobreAmbar", fundo: "ambar", minimo: 4.5 },
  { id: "botao-laranja", frente: "textoSobreLaranja", fundo: "laranja", minimo: 4.5 },
  { id: "foco-fundo", frente: "ambar", fundo: "fundo", minimo: 3 },
  { id: "foco-superficie-alta", frente: "ambar", fundo: "superficieAlta", minimo: 3 },
  { id: "borda-campo-fundo", frente: "bordaCampo", fundo: "fundo", minimo: 3 },
  { id: "borda-campo-superficie", frente: "bordaCampo", fundo: "superficie", minimo: 3 },
];

const canal = (v) => {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const luminancia = (hex) => {
  const n = Number.parseInt(hex.slice(1), 16);
  return 0.2126 * canal((n >> 16) & 255) + 0.7152 * canal((n >> 8) & 255) + 0.0722 * canal(n & 255);
};

/** Razão de contraste WCAG entre duas cores `#RRGGBB` (1 a 21). */
export function contraste(a, b) {
  const [claro, escuro] = [luminancia(a), luminancia(b)].sort((x, y) => y - x);
  return (claro + 0.05) / (escuro + 0.05);
}

const kebab = (s) => s.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);

/** Objeto para `style`: só variáveis `--arion-*`, nunca mexe nas variáveis do resto do app. */
export function variaveisCss() {
  return Object.fromEntries(Object.entries(PALETA).map(([k, v]) => [`--arion-${kebab(k)}`, v]));
}
