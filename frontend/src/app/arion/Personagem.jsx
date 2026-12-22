// Personagem do Arion (issue #841): busto humanoide tecnológico desenhado em SVG, sem imagem externa.
// Uma única "luz": o visor âmbar. Os estados só trocam classes/atributos; o movimento está em arion.css
// (transform/opacity, desligado em prefers-reduced-motion, e cada estado continua legível parado).
import { useId } from "react";
import { variaveisCss } from "../../domain/arionPaleta.js";
import "./arion.css";

export const ROTULOS_DO_ESTADO = {
  ocioso: "Arion, pronto para ajudar",
  ouvindo: "Arion está ouvindo",
  pensando: "Arion está pensando",
  respondendo: "Arion está respondendo",
  executando: "Arion está executando a operação",
  aguardando: "Arion aguarda a sua confirmação",
  concluido: "Arion concluiu a operação",
  atencao: "Arion precisa da sua atenção",
};

const TAMANHOS = { compacto: 44, grande: 168 };
// Compacto enquadra só a cabeça e o ombro; grande mostra o busto inteiro.
const ENQUADRAMENTO = { compacto: "20 -2 120 120", grande: "0 -12 160 192" };

const limitar = (n) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);

export default function Personagem({ estado = "ocioso", tamanho = "grande", nivel = 0 }) {
  const id = useId().replace(/\W/g, "");
  const chave = estado in ROTULOS_DO_ESTADO ? estado : "ocioso";
  const t = tamanho === "compacto" ? "compacto" : "grande";
  const px = TAMANHOS[t];
  const url = (nome) => `url(#${nome}-${id})`;
  const cor = (token) => ({ stopColor: `var(--arion-${token})` });

  return (
    <svg
      className="arion-personagem"
      role="img"
      aria-label={ROTULOS_DO_ESTADO[chave]}
      data-estado={chave}
      data-tamanho={t}
      viewBox={ENQUADRAMENTO[t]}
      width={px}
      height={t === "compacto" ? px : Math.round((px * 192) / 160)}
      focusable="false"
      style={{ ...variaveisCss(), "--arion-nivel": limitar(nivel) }}
    >
      <defs>
        <linearGradient id={`casca-${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" style={cor("grafite-alto")} />
          <stop offset="1" style={cor("grafite")} />
        </linearGradient>
        <linearGradient id={`rosto-${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" style={cor("grafite")} />
          <stop offset="1" style={cor("grafite-baixo")} />
        </linearGradient>
        <linearGradient id={`corpo-${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" style={cor("grafite-alto")} />
          <stop offset="0.55" style={cor("grafite")} />
          <stop offset="1" style={cor("grafite-baixo")} />
        </linearGradient>
        <radialGradient id={`halo-${id}`}>
          <stop offset="0" className="p-halo-cor" stopOpacity="0.55" />
          <stop offset="1" className="p-halo-cor" stopOpacity="0" />
        </radialGradient>
      </defs>

      <g className="p-figura">
        {/* tronco e pescoço */}
        <path
          d="M30 180 C30 130 50 106 80 103 C110 106 130 130 130 180 Z"
          fill={url("corpo")}
          stroke="var(--arion-grafite-alto)"
          strokeWidth="1.2"
        />
        <path
          d="M62 105 L80 130 L98 105"
          fill="none"
          stroke="var(--arion-borda)"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
        <rect x="72" y="142" width="16" height="3" rx="1.5" className="p-peito" />
        <rect x="70" y="88" width="20" height="18" rx="4" fill="var(--arion-grafite-baixo)" />

        {/* cabeça: casca, orelhas, rosto */}
        <rect
          x="38"
          y="48"
          width="8"
          height="20"
          rx="3.5"
          fill="var(--arion-grafite)"
          stroke="var(--arion-borda)"
        />
        <rect
          x="114"
          y="48"
          width="8"
          height="20"
          rx="3.5"
          fill="var(--arion-grafite)"
          stroke="var(--arion-borda)"
        />
        <rect
          x="44"
          y="22"
          width="72"
          height="68"
          rx="27"
          fill={url("casca")}
          stroke="var(--arion-grafite-alto)"
          strokeWidth="1.2"
        />
        <rect x="49" y="27" width="62" height="58" rx="22" fill={url("rosto")} />
        <path
          d="M60 31 Q80 26 100 31"
          fill="none"
          stroke="var(--arion-texto)"
          strokeWidth="1.2"
          strokeLinecap="round"
          opacity="0.14"
        />

        {/* visor */}
        <rect x="53" y="44" width="54" height="24" rx="12" fill="var(--arion-visor)" />
        <rect
          x="53"
          y="44"
          width="54"
          height="24"
          rx="12"
          fill="none"
          className="p-aro"
          strokeWidth="1.2"
        />
        <path
          d="M62 47.5 H98"
          stroke="var(--arion-texto)"
          strokeWidth="1"
          strokeLinecap="round"
          opacity="0.12"
        />

        <g className="p-halo">
          <circle cx="67" cy="56" r="17" fill={url("halo")} />
          <circle cx="93" cy="56" r="17" fill={url("halo")} />
        </g>
        <g className="p-varredura">
          <g className="p-olhos">
            <rect className="p-olho" x="61" y="50" width="12" height="12" rx="5" />
            <rect className="p-olho" x="87" y="50" width="12" height="12" rx="5" />
            <circle cx="64.5" cy="53.5" r="1.6" fill="var(--arion-texto)" opacity="0.7" />
            <circle cx="90.5" cy="53.5" r="1.6" fill="var(--arion-texto)" opacity="0.7" />
          </g>
        </g>
        <g className="p-barras">
          {[
            [62, 6],
            [71, 12],
            [80, 16],
            [89, 12],
            [98, 6],
          ].map(([x, h], i) => (
            <rect
              key={x}
              className="p-barra"
              x={x - 1.5}
              y={56 - h / 2}
              width="3"
              height={h}
              rx="1.5"
              style={{ animationDelay: `${i * 90}ms` }}
            />
          ))}
        </g>
      </g>

      {/* anéis e arco: fora da figura para não respirarem junto */}
      <circle className="p-anel" cx="80" cy="56" r="52" fill="none" strokeWidth="2" />
      <circle className="p-anel p-anel-2" cx="80" cy="56" r="58" fill="none" strokeWidth="1" />
      <circle
        className="p-arco"
        cx="80"
        cy="56"
        r="56"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeDasharray="78 274"
      />

      {/* selos de estado, canto superior direito */}
      <g className="p-selo p-selo-pergunta">
        <circle cx="124" cy="24" r="12" className="p-selo-ambar" />
        <path
          d="M119.5 21 Q119.5 16.5 124 16.5 Q128.5 16.5 128.5 20.5 Q128.5 23 124 25 V27"
          fill="none"
          strokeWidth="2.2"
          strokeLinecap="round"
          className="p-selo-tinta"
        />
        <circle cx="124" cy="31" r="1.4" className="p-selo-tinta-fill" />
      </g>
      <g className="p-selo p-selo-check">
        <circle cx="124" cy="24" r="12" className="p-selo-ambar" />
        <path
          d="M118 24.5 L122.5 29 L130.5 19"
          fill="none"
          strokeWidth="2.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="p-selo-tinta"
        />
      </g>
      <g className="p-selo p-selo-atencao">
        <circle cx="124" cy="24" r="12" className="p-selo-laranja" />
        <path
          d="M124 17.5 V25.5"
          fill="none"
          strokeWidth="2.6"
          strokeLinecap="round"
          className="p-selo-tinta-laranja"
        />
        <circle cx="124" cy="30.5" r="1.5" className="p-selo-tinta-laranja-fill" />
      </g>
    </svg>
  );
}
