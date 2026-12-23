// Cabeçalho da tela ARION (issue #841, passo 3.3): personagem compacto, nome, estado em palavras
// (aria-live), nível de autonomia com texto e os dois acessos (Histórico e Controles).
import { History, SlidersHorizontal } from "lucide-react";
import Personagem from "./Personagem.jsx";

export const TEXTO_DO_ESTADO = {
  ocioso: "Pronto para ajudar",
  ouvindo: "Ouvindo",
  pensando: "Pensando",
  respondendo: "Respondendo",
  executando: "Executando a operação",
  aguardando: "Aguardando sua confirmação",
  concluido: "Operação concluída",
  atencao: "Precisa da sua atenção",
};

const ANUNCIAR = new Set(["aguardando", "concluido", "atencao"]);

export default function Cabecalho({
  estado = "ocioso",
  autonomia,
  nivelDeVoz = 0,
  onHistorico,
  onControles,
}) {
  const chave = estado in TEXTO_DO_ESTADO ? estado : "ocioso";
  return (
    <header className="ar-cabecalho">
      <span aria-hidden="true" className="ar-cabecalho-personagem">
        <Personagem estado={chave} tamanho="compacto" nivel={nivelDeVoz} />
      </span>
      <div className="ar-cabecalho-texto">
        <h2 className="ar-nome" aria-label="Arion">
          ARION
        </h2>
        <p className="ar-estado" data-testid="arion-estado">
          {TEXTO_DO_ESTADO[chave]}
        </p>
        {/* único aviso automático do estado: só quando pede algo da pessoa (a conversa anuncia as respostas) */}
        <output className="sr-only" data-testid="arion-estado-aviso">
          {ANUNCIAR.has(chave) ? TEXTO_DO_ESTADO[chave] : ""}
        </output>
      </div>
      <span aria-hidden="true" className="ar-quebra" />
      {autonomia?.texto && (
        <span className="ar-chip-nivel" data-nivel={autonomia.nivel} data-testid="arion-autonomia">
          <span aria-hidden="true" className="ar-chip-ponto" />
          {autonomia.texto}
        </span>
      )}
      <button
        type="button"
        className="ar-icone btn-press"
        aria-label="Histórico do Arion"
        onClick={onHistorico}
      >
        <History size={20} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="ar-icone btn-press"
        aria-label="Controles do Arion"
        onClick={onControles}
      >
        <SlidersHorizontal size={20} aria-hidden="true" />
      </button>
    </header>
  );
}
