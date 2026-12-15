import { RotateCcw } from "lucide-react";
import { useState } from "react";
import { descricaoDaTransicao, podeReverter } from "../../domain/botAprendizado.js";
import { mensagemAmigavel } from "../../lib/erros.js";
import { FadeIn, Presence, Skeleton, fadeScale } from "../../ui/motion/index.js";
import { C, fmtDataHora } from "../tabShared.jsx";

const botao = (cor) => ({
  background: cor ? `${cor}22` : C.panel2,
  color: cor ?? C.inkSoft,
  border: `1px solid ${cor ? `${cor}66` : C.border}`,
});

/** Confirmação antes de reverter: mostra o texto de agora e o texto para onde volta. */
function ConfirmaReversao({ licao, transicao, onConfirmar, onCancelar, salvando }) {
  return (
    <Presence when={!!transicao} duration={200} {...fadeScale}>
      <div
        className="fixed inset-0 z-50 flex items-center justify-center p-4"
        style={{ background: "rgba(0,0,0,0.5)" }}
        role="dialog"
        aria-modal="true"
        aria-label="Confirmar reversão da lição"
      >
        <div
          className="rounded-xl p-4 w-full"
          style={{ background: C.panel, maxWidth: 380, maxHeight: "85vh", overflowY: "auto" }}
        >
          <div className="text-sm font-semibold mb-2" style={{ color: C.ink }}>
            Reverter para esta versão?
          </div>
          <div className="text-[11px] mb-1" style={{ color: C.inkFaint }}>
            Texto de agora
          </div>
          <div
            className="text-[12px] rounded-md px-2.5 py-2 mb-2"
            style={{ background: C.panel2, color: C.inkSoft, overflowWrap: "anywhere" }}
          >
            {licao.content}
          </div>
          <div className="text-[11px] mb-1" style={{ color: C.inkFaint }}>
            Texto depois de reverter
          </div>
          <div
            className="text-[12px] rounded-md px-2.5 py-2 mb-3"
            style={{ background: C.amberSoft, color: C.ink, overflowWrap: "anywhere" }}
          >
            {transicao?.dados?.content_antes}
          </div>
          <div className="text-[11px] mb-3" style={{ color: C.inkSoft }}>
            O estado também volta ao de antes. Fica registrado no histórico.
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onConfirmar}
              disabled={salvando}
              className="btn-press toque-at text-xs px-3 py-1.5 rounded-md font-medium disabled:opacity-40"
              style={{ background: C.amber, color: C.onBrand }}
            >
              {salvando ? "Revertendo…" : "Sim, reverter"}
            </button>
            <button
              type="button"
              onClick={onCancelar}
              className="btn-press toque-at text-xs px-3 py-1.5 rounded-md"
              style={botao()}
            >
              Cancelar
            </button>
          </div>
        </div>
      </div>
    </Presence>
  );
}

/** Histórico recolhível de uma lição, com "Reverter para esta versão" em cada mudança. */
export default function HistoricoDaLicao({ licao, carregar, onReverter }) {
  const [aberto, setAberto] = useState(false);
  const [itens, setItens] = useState(null);
  const [erro, setErro] = useState("");
  const [alvo, setAlvo] = useState(null);
  const [salvando, setSalvando] = useState(false);

  const abrirOuFechar = async () => {
    const abrindo = !aberto;
    setAberto(abrindo);
    if (!abrindo) return;
    setErro("");
    setItens(null);
    try {
      setItens(await carregar(licao));
    } catch (e) {
      setErro(mensagemAmigavel(e, "Não foi possível carregar o histórico."));
      setItens([]);
    }
  };

  const confirmar = async () => {
    setSalvando(true);
    setErro("");
    try {
      await onReverter(licao, alvo);
      setAlvo(null);
      setItens(await carregar(licao));
    } catch (e) {
      setErro(mensagemAmigavel(e, "Não foi possível reverter."));
      setAlvo(null);
    } finally {
      setSalvando(false);
    }
  };

  return (
    <div className="mt-2">
      <button
        type="button"
        onClick={abrirOuFechar}
        aria-expanded={aberto}
        aria-label={`Histórico de ${licao.title}`}
        className="btn-press toque-at text-[11px] underline"
        style={{ color: C.inkSoft }}
      >
        {aberto ? "Ocultar histórico" : "Ver histórico"}
      </button>
      <Presence when={aberto} duration={200}>
        <div className="mt-1.5 space-y-1.5">
          {erro && (
            <div className="text-[11px]" style={{ color: C.red }}>
              {erro}
            </div>
          )}
          {itens === null ? (
            <Skeleton height={32} width="100%" />
          ) : itens.length === 0 && !erro ? (
            <div className="text-[11px]" style={{ color: C.inkFaint }}>
              Sem mudanças registradas.
            </div>
          ) : (
            itens.map((t) => {
              const d = descricaoDaTransicao(t);
              return (
                <FadeIn key={t.id}>
                  <div
                    className="rounded-md px-2.5 py-1.5 text-[11px]"
                    style={{ background: C.panel, color: C.inkSoft }}
                  >
                    <div>
                      {fmtDataHora(t.em)} · {d.de} → {d.para}
                      {d.motivo ? ` · ${d.motivo}` : ""}
                    </div>
                    {t.por === null || t.por === undefined ? (
                      <div style={{ color: C.inkFaint }}>Feito pelo sistema</div>
                    ) : (
                      <div style={{ color: C.inkFaint }}>Feito por uma pessoa da equipe</div>
                    )}
                    {podeReverter(t) && (
                      <button
                        type="button"
                        onClick={() => setAlvo(t)}
                        aria-label={`Reverter ${licao.title} para esta versão`}
                        className="btn-press toque-at flex items-center gap-1 text-[11px] px-2 py-1 rounded-md mt-1"
                        style={botao()}
                      >
                        <RotateCcw size={12} /> Reverter para esta versão
                      </button>
                    )}
                  </div>
                </FadeIn>
              );
            })
          )}
        </div>
      </Presence>
      <ConfirmaReversao
        licao={licao}
        transicao={alvo}
        onConfirmar={confirmar}
        onCancelar={() => setAlvo(null)}
        salvando={salvando}
      />
    </div>
  );
}
