import { Check, Pencil, X } from "lucide-react";
import { useEffect, useState } from "react";
import { estadoDoCartao } from "../../domain/assistente.js";
import { FadeIn, Presence, ProgressBar } from "../../ui/motion/index.js";

const TITULO = {
  criar: "Nova reserva",
  mudar: "Alteração de reserva",
  cancelar: "Cancelamento de reserva",
  lancar_rascunho: "Lançar reserva pronta",
  descartar_rascunho: "Descartar reserva pronta",
  resolver_pendencia: "Fechar pendência",
  ensinar: "Ensino do Arion",
  ensinar_lugar: "Lugar para o Arion",
  costume: "Endereço de costume",
  instruir_cliente: "Instrução sobre o passageiro",
};

const ENSINO = new Set(["ensinar", "ensinar_lugar", "costume", "instruir_cliente"]);

const ESTADO = {
  aguardando: "Aguardando confirmação",
  executando: "Gravando",
  concluida: "Concluída",
  falhou: "Não gravou",
  expirada: "Expirada",
  recusada: "Recusada",
  substituida: "Substituída",
};

const TEXTO_FIXO = {
  expirada: "A proposta expirou. Peça de novo e eu preparo outra.",
  recusada: "Nada foi alterado.",
  substituida: "Foi trocada por uma proposta mais nova.",
};

/** Reavalia o cartão quando a validade chega, sem depender de outra ação na tela. */
function useReavaliarNaValidade(expiraEm, ativo) {
  const [, setN] = useState(0);
  useEffect(() => {
    const falta = Date.parse(expiraEm) - Date.now();
    if (!ativo || !(falta > 0)) return undefined;
    const t = setTimeout(() => setN((n) => n + 1), Math.min(falta + 50, 2 ** 31 - 1));
    return () => clearTimeout(t);
  }, [expiraEm, ativo]);
}

/**
 * A descrição vem pronta do servidor. "Mudar X → Y" vira Atual/Novo; "Rótulo: valor" vira linha própria;
 * o resto é a proposta em si. Nada é inventado: o que o servidor não disse não aparece.
 */
export function linhasDaProposta(descricao) {
  const texto = String(descricao ?? "").trim();
  const [cabeca, ...resto] = texto.split("\n").filter(Boolean);
  const linhas = [];
  const seta = (cabeca ?? "").split("→");
  if (seta.length === 2) {
    linhas.push({ rotulo: "Atual", valor: seta[0].replace(/^Mudar\s+/i, "").trim() });
    linhas.push({ rotulo: "Novo", valor: seta[1].trim() });
  } else if (cabeca) {
    const m = cabeca.match(/^([^:]{2,24}):\s+(.+)$/);
    linhas.push(m ? { rotulo: m[1], valor: m[2] } : { rotulo: "Proposta", valor: cabeca });
  }
  for (const l of resto) {
    const m = l.match(/^([^:]{2,24}):\s+(.+)$/);
    linhas.push(m ? { rotulo: m[1], valor: m[2] } : { rotulo: "Detalhe", valor: l });
  }
  return linhas;
}

/**
 * Formato estruturado do servidor: cabeçalho "Rótulo: valor" e, por alteração, o trio Campo/Atual/Novo.
 * Devolve { topo, campos }. Sem nenhuma linha "Campo:" (descrição antiga) tudo fica em `topo`, como em linhasDaProposta.
 */
export function blocosDaProposta(descricao) {
  const texto = String(descricao ?? "");
  if (!/^Campo:\s/m.test(texto)) return { topo: linhasDaProposta(texto), campos: [] };
  const topo = [];
  const campos = [];
  for (const l of texto.split("\n").filter(Boolean)) {
    const m = l.match(/^([^:]{2,24}):\s+(.+)$/);
    const atual = campos.at(-1);
    if (m?.[1] === "Campo") campos.push({ rotulo: m[2], atual: null, novo: null });
    else if (atual && m && (m[1] === "Atual" || m[1] === "Novo"))
      atual[m[1] === "Atual" ? "atual" : "novo"] = m[2];
    else if (!atual) topo.push(m ? { rotulo: m[1], valor: m[2] } : { rotulo: "Detalhe", valor: l });
  }
  return { topo, campos };
}

const brl = (v) => `R$ ${String(v).replace(".", ",")}`;

const botao =
  "btn-press flex items-center justify-center gap-1.5 rounded-xl min-h-[44px] px-4 text-[15px] font-semibold disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--arion-ambar)]";

export default function CartaoDeOperacao({
  acao,
  corrigindoId,
  onConfirmar,
  onCorrigir,
  onCancelar,
}) {
  useReavaliarNaValidade(acao.expira_em, acao.estado === "aguardando");
  const estado = estadoDoCartao(acao);
  const aberta = estado === "aguardando";
  const executando = estado === "executando";
  const ruim = estado === "falhou" || estado === "expirada" || Boolean(acao.erro);
  const apagado = ["recusada", "substituida", "expirada"].includes(estado);
  const { topo: linhas, campos } = blocosDaProposta(acao.descricao);
  const fim = acao.resultado || TEXTO_FIXO[estado];
  const emCorrecao = aberta && corrigindoId != null && corrigindoId === acao.proposta_id;
  const cor = ruim ? "var(--arion-laranja)" : "var(--arion-ambar)";

  return (
    <FadeIn
      variant="pop"
      as="article"
      data-acao={estado}
      data-corrigindo={emCorrecao ? "sim" : undefined}
      aria-label={TITULO[acao.tipo] ?? "Operação"}
      className="rounded-2xl overflow-hidden mt-3"
      style={{
        background: "var(--arion-superficie)",
        boxShadow: `inset 0 0 0 ${emCorrecao ? 2 : 1}px ${aberta || ruim ? cor : "var(--arion-borda)"}`,
        opacity: apagado ? 0.7 : 1,
        transition: "opacity var(--motion-base) var(--ease-out-quart)",
      }}
    >
      <div className="px-4 pt-3.5 pb-3" style={{ overflowWrap: "anywhere" }}>
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-[16px] font-semibold" style={{ color: "var(--arion-texto)" }}>
            {TITULO[acao.tipo] ?? "Operação"}
          </h3>
          <span
            className="flex items-center gap-1 text-[13px] font-semibold shrink-0"
            style={{
              color: ruim
                ? "var(--arion-laranja)"
                : aberta
                  ? "var(--arion-ambar)"
                  : "var(--arion-texto-suave)",
            }}
          >
            {estado === "concluida" && <Check size={14} aria-hidden="true" />}
            {estado === "concluida" && acao.replay
              ? "Já estava concluída"
              : (ESTADO[estado] ?? estado)}
          </span>
        </div>

        {emCorrecao && (
          <p
            className="m-0 mt-1 text-[13px] font-semibold"
            data-testid="arion-cartao-corrigindo"
            style={{ color: "var(--arion-ambar)" }}
          >
            Corrigindo esta proposta
          </p>
        )}

        <dl
          className="mt-2.5 grid gap-x-3 gap-y-1.5 text-[14px]"
          style={{ gridTemplateColumns: "auto 1fr" }}
        >
          {linhas.map((l, i) => (
            <div key={`${l.rotulo}-${i}`} className="contents">
              <dt style={{ color: "var(--arion-texto-suave)" }}>{l.rotulo}</dt>
              <dd
                className="m-0"
                style={{
                  color: "var(--arion-texto)",
                  fontWeight: l.rotulo === "Novo" ? 600 : 400,
                }}
              >
                {l.valor}
              </dd>
            </div>
          ))}
          {acao.valor_solicitado != null && (
            <>
              <dt style={{ color: "var(--arion-texto-suave)" }}>Valor pedido</dt>
              <dd className="m-0" style={{ color: "var(--arion-texto)" }}>
                {brl(acao.valor_solicitado)}, mas vale a tabela
              </dd>
            </>
          )}
          <dt style={{ color: "var(--arion-texto-suave)" }}>Origem</dt>
          <dd className="m-0" style={{ color: "var(--arion-texto)" }}>
            {ENSINO.has(acao.tipo) ? "Ensino do Arion" : "Operação administrativa"}
          </dd>
        </dl>

        {campos.length > 0 && (
          <ul className="list-none m-0 mt-3 p-0 grid gap-2.5" aria-label="O que muda">
            {campos.map((c, i) => (
              <li
                key={`${c.rotulo}-${i}`}
                data-campo={c.rotulo}
                className="rounded-xl px-3 py-2"
                style={{ background: "var(--arion-superficie-alta)" }}
              >
                <p className="m-0 text-[13px]" style={{ color: "var(--arion-texto-suave)" }}>
                  {c.rotulo}
                </p>
                {c.atual != null && (
                  <p
                    className="m-0 mt-0.5 text-[14px] line-through"
                    style={{ color: "var(--arion-texto-suave)" }}
                  >
                    <span className="sr-only">Atual: </span>
                    {c.atual}
                  </p>
                )}
                <p
                  className="m-0 mt-0.5 text-[15px] font-semibold"
                  style={{ color: "var(--arion-ambar)" }}
                >
                  <span className="sr-only">Novo: </span>
                  {c.novo}
                </p>
              </li>
            ))}
          </ul>
        )}

        {acao.aviso && (
          <p className="text-[13px] mt-2.5" style={{ color: "var(--arion-texto-suave)" }}>
            {acao.aviso}
          </p>
        )}
        {acao.erro && (
          <p className="text-[14px] mt-2.5 font-medium" style={{ color: "var(--arion-laranja)" }}>
            {acao.erro}
          </p>
        )}
        {fim && (
          <p
            className="text-[14px] mt-2.5"
            style={{ color: ruim ? "var(--arion-laranja)" : "var(--arion-texto-suave)" }}
          >
            {fim}
          </p>
        )}
        {executando && (
          <div className="mt-3">
            <ProgressBar
              label={acao.decisao === "recusar" ? "Cancelando a proposta" : "Gravando no app"}
              color="var(--arion-ambar)"
              trackColor="var(--arion-borda)"
            />
          </div>
        )}
      </div>

      <Presence when={aberta || executando} duration={120}>
        {(est) => (
          <div
            className="flex flex-wrap gap-2 px-3 pb-3"
            style={{
              opacity: est === "entered" ? 1 : 0,
              transition: "opacity 120ms var(--ease-in)",
            }}
          >
            <button
              type="button"
              disabled={!aberta || executando}
              onClick={() => aberta && !executando && onConfirmar(acao)}
              className={`${botao} flex-1`}
              style={{ background: "var(--arion-ambar)", color: "var(--arion-texto-sobre-ambar)" }}
            >
              <Check size={17} aria-hidden="true" /> {acao.erro ? "Tentar de novo" : "Confirmar"}
            </button>
            <button
              type="button"
              disabled={!aberta || executando}
              onClick={() => aberta && !executando && onCorrigir(acao)}
              className={botao}
              style={{
                color: "var(--arion-texto)",
                boxShadow: "inset 0 0 0 1px var(--arion-borda-campo)",
              }}
            >
              <Pencil size={15} aria-hidden="true" /> Corrigir
            </button>
            <button
              type="button"
              disabled={!aberta || executando}
              onClick={() => aberta && !executando && onCancelar(acao)}
              className={botao}
              style={{ color: "var(--arion-texto-suave)" }}
            >
              <X size={16} aria-hidden="true" /> Cancelar
            </button>
          </div>
        )}
      </Presence>
    </FadeIn>
  );
}
