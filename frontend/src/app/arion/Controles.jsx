// Controles do Arion (issue #841, passo 3.3): folha com o que ele está fazendo agora, o que cada
// nível de autonomia quer dizer (em linguagem simples) e a saída para o Assistente antigo.
import { variaveisCss } from "../../domain/arionPaleta.js";
import { FolhaDeBaixo } from "../../ui/FolhaDeBaixo.jsx";
import { TEXTO_DO_ESTADO } from "./Cabecalho.jsx";

const NIVEIS = [
  ["consulta", "Consulta", "O Arion só olha informações que você pode ver. Nada é alterado."],
  ["preparacao", "Preparação", "Ele organiza os dados e monta uma proposta. Ainda nada é gravado."],
  [
    "confirmacao",
    "Confirmação",
    "A proposta espera por você. Só o seu Confirmar libera a operação.",
  ],
  ["execucao", "Execução", "Depois do seu Confirmar, o sistema confere as condições e grava."],
  [
    "supervisao",
    "Supervisão",
    "O Arion analisa o atendimento e sugere melhorias. Não altera nada.",
  ],
];

export default function Controles({
  aberta,
  onFechar,
  estado = "ocioso",
  autonomia,
  leitura,
  onNovaConversa,
  onMemoria,
  onAbrirAntigo,
}) {
  return (
    <FolhaDeBaixo
      aberta={aberta}
      onFechar={onFechar}
      titulo="Controles do Arion"
      testId="arion-controles"
    >
      <div className="arion-tela ar-controles" style={variaveisCss()}>
        <section aria-label="O que o Arion está fazendo">
          <h3 className="ar-controles-titulo">Agora</h3>
          <p className="ar-controles-agora">
            {TEXTO_DO_ESTADO[estado] ?? TEXTO_DO_ESTADO.ocioso}
            {autonomia?.texto ? `. ${autonomia.texto}.` : ""}
          </p>
        </section>
        <section aria-label="Níveis de autonomia">
          <h3 className="ar-controles-titulo">Como o Arion trabalha</h3>
          <ul className="ar-niveis">
            {NIVEIS.map(([nivel, nome, texto]) => (
              <li key={nivel} data-atual={autonomia?.nivel === nivel ? "sim" : "nao"}>
                <span className="ar-nivel-nome">
                  <strong>{nome}</strong>
                  {autonomia?.nivel === nivel && <span className="ar-nivel-agora"> (agora)</span>}
                </span>
                <span className="ar-nivel-texto">{texto}</span>
              </li>
            ))}
          </ul>
        </section>
        <div className="ar-controles-acoes">
          {leitura && (
            <button
              type="button"
              className="ar-botao-2 btn-press"
              aria-pressed={leitura.ligada}
              onClick={() => {
                if (!leitura.ligada) leitura.falar("Vou ler as respostas.");
                leitura.alternar();
              }}
            >
              {leitura.ligada ? "Parar de ler as respostas" : "Ler as respostas em voz alta"}
            </button>
          )}
          {onNovaConversa && (
            <button type="button" className="ar-botao-2 btn-press" onClick={onNovaConversa}>
              Nova conversa
            </button>
          )}
          {onMemoria && (
            <button type="button" className="ar-botao-2 btn-press" onClick={onMemoria}>
              Memória do Arion
            </button>
          )}
          <button type="button" className="ar-botao-2 btn-press" onClick={onAbrirAntigo}>
            Usar o Assistente antigo
          </button>
        </div>
      </div>
    </FolhaDeBaixo>
  );
}
