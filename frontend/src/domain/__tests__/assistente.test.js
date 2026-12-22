import { describe, expect, it } from "vitest";
import {
  cartaoComEstadoDoServidor,
  cartaoDaDecisao,
  cartaoRestaurado,
  estadoDoCartao,
  marcarSubstituidas,
  pedidoDaPendencia,
  pendenciaProntaParaFechar,
  propostaParaAVoz,
  relogio,
  respostaDaFala,
  textoParaFalar,
} from "../assistente.js";

describe("assistente na tela (#516)", () => {
  it("o pedido da pendência mostra o assunto e leva o detalhe e o id para o modelo", () => {
    const p = pedidoDaPendencia({
      id: "p1",
      assunto: "Agendado não lançou",
      cliente: "Maria",
      phone: "98999998888",
      detail: "o cliente escreveu 2 e ficou 3",
      source: "whatsapp",
    });
    expect(p.texto).toBe("Resolva a pendência: Agendado não lançou (Maria · 98999998888)");
    expect(p.contexto).toContain("pendência id p1");
    expect(p.contexto).toContain("o cliente escreveu 2");
    expect(p.contexto).toContain("Telefone do cliente: 98999998888");
    expect(p.pendencia).toEqual({ id: "p1", assunto: "Agendado não lançou" });
    const vazio = pedidoDaPendencia({ id: "p2" });
    expect(vazio.texto).toBe("Resolva a pendência: sem assunto");
    expect(vazio.contexto).toContain("origem manual");
    expect(vazio.contexto).not.toContain("Telefone");
  });

  it("só fala exata confirma ou descarta", () => {
    expect(respostaDaFala("Sim.")).toBe("sim");
    expect(respostaDaFala("Pode confirmar!")).toBe("sim");
    expect(respostaDaFala("Não")).toBe("nao");
    expect(respostaDaFala("deixa pra lá")).toBe("nao");
    expect(respostaDaFala("sim, mas na sexta")).toBeNull();
    expect(respostaDaFala("cancela a reserva da Maria")).toBeNull();
    expect(respostaDaFala("")).toBeNull();
  });

  it("a voz só confirma quando há uma proposta aberta na última resposta", () => {
    const a = { id: "1", estado: "aguardando" };
    expect(propostaParaAVoz([{ papel: "assistente", acoes: [a] }])).toBe(a);
    expect(
      propostaParaAVoz([{ papel: "assistente", acoes: [a, { id: "2", estado: "aguardando" }] }]),
    ).toBeNull();
    expect(
      propostaParaAVoz([
        { papel: "assistente", acoes: [a] },
        { papel: "assistente", texto: "ok" },
      ]),
    ).toBeNull();
    expect(propostaParaAVoz([])).toBeNull();
    expect(propostaParaAVoz(undefined)).toBeNull();
  });

  it("a pendência pode ser fechada depois de gravar o que resolve", () => {
    const pedido = { papel: "usuario", pendencia: { id: "p1", assunto: "x" } };
    const com = (...acoes) => [pedido, { papel: "assistente", acoes }];
    expect(pendenciaProntaParaFechar(com({ tipo: "criar", estado: "concluida" }))).toEqual({
      id: "p1",
      assunto: "x",
    });
    expect(pendenciaProntaParaFechar(com({ tipo: "criar", estado: "aguardando" }))).toBeNull();
    expect(pendenciaProntaParaFechar(com({ tipo: "ensinar", estado: "concluida" }))).toBeNull();
    expect(
      pendenciaProntaParaFechar(
        com(
          { tipo: "criar", estado: "concluida" },
          { tipo: "resolver_pendencia", estado: "concluida" },
        ),
      ),
    ).toBeNull();
    expect(
      pendenciaProntaParaFechar(
        com(
          { tipo: "criar", estado: "concluida" },
          { tipo: "resolver_pendencia", estado: "aguardando" },
        ),
      ),
    ).toBeNull();
    expect(pendenciaProntaParaFechar([{ papel: "usuario" }])).toBeNull();
    expect(pendenciaProntaParaFechar(undefined)).toBeNull();
  });

  it("lê em voz alta sem telefone nem marcação e pergunta quando há proposta", () => {
    expect(textoParaFalar("**Preparei** a reserva de Maria (98 98888-7777). R$ 60,00.")).toBe(
      "Preparei a reserva de Maria. 60 reais.",
    );
    expect(textoParaFalar("Preparei.", [{ estado: "aguardando" }])).toBe("Preparei. Confirma?");
    expect(textoParaFalar("Duas.", [{}, {}])).toBe("Duas. Confira os cartões na tela.");
    expect(textoParaFalar("Feito.", [{ estado: "concluida" }])).toBe("Feito.");
    expect(textoParaFalar("a".repeat(500))).toHaveLength(320);
    expect(textoParaFalar(`Curta. ${"b".repeat(400)}.`)).toBe("Curta.");
    expect(textoParaFalar(null)).toBe("");
  });

  it("relógio da gravação", () => {
    expect(relogio(0)).toBe("0:00");
    expect(relogio(7900)).toBe("0:07");
    expect(relogio(61_000)).toBe("1:01");
    expect(relogio(-5)).toBe("0:00");
  });

  it("cartão vencido, substituído ou concluído nunca fica executável (5.5)", () => {
    const agora = Date.parse("2026-12-22T12:00:00Z");
    const aberta = { estado: "aguardando", expira_em: "2026-12-22T12:10:00Z" };
    expect(estadoDoCartao(aberta, agora)).toBe("aguardando");
    expect(estadoDoCartao({ ...aberta, expira_em: "2026-12-22T12:00:00Z" }, agora)).toBe(
      "expirada",
    );
    expect(estadoDoCartao({ ...aberta, expira_em: "2026-12-22T11:00:00Z" }, agora)).toBe(
      "expirada",
    );
    expect(estadoDoCartao({ estado: "concluida", expira_em: "2026-12-22T11:00:00Z" }, agora)).toBe(
      "concluida",
    );
    expect(estadoDoCartao({ estado: "substituida" }, agora)).toBe("substituida");
    expect(propostaParaAVoz([{ papel: "assistente", acoes: [aberta] }], agora)).toBe(aberta);
    expect(
      propostaParaAVoz(
        [{ papel: "assistente", acoes: [{ ...aberta, expira_em: "2026-12-22T11:00:00Z" }] }],
        agora,
      ),
    ).toBeNull();
  });

  it("o estado do cartão é o que o servidor devolve, sem inferir de código", () => {
    expect(
      cartaoDaDecisao({ ok: true, codigo: "CONCLUIDA", estado: "concluida", mensagem: "Feito." }),
    ).toEqual({ estado: "concluida", resultado: "Feito.", erro: null, replay: false });
    expect(
      cartaoDaDecisao({ ok: true, estado: "concluida", replay: true, mensagem: "Lançada." }),
    ).toMatchObject({ estado: "concluida", replay: true });
    expect(cartaoDaDecisao({ ok: true, codigo: "RECUSADA", estado: "recusada" }).estado).toBe(
      "recusada",
    );
    // a reserva ou o preço mudou: o servidor expira a proposta e o texto manda pedir de novo
    const mudou = cartaoDaDecisao({
      ok: false,
      codigo: "RESERVA_MUDOU",
      estado: "expirada",
      mensagem: "A reserva mudou depois da proposta. Peça de novo.",
    });
    expect(mudou).toMatchObject({ estado: "expirada", resultado: expect.stringContaining("Peça") });
    expect(cartaoDaDecisao({ ok: false, estado: "substituida" }).estado).toBe("substituida");
    expect(cartaoDaDecisao({ ok: false, estado: "falhou", mensagem: "x" }).estado).toBe("falhou");
    // falha que não encerra a proposta (sem permissão, preço sem autorização) ou resposta sem estado: segue aguardando
    expect(
      cartaoDaDecisao({
        ok: false,
        codigo: "SEM_PERMISSAO",
        estado: "aguardando",
        mensagem: "Sem.",
      }),
    ).toMatchObject({ estado: "aguardando", erro: "Sem." });
    expect(cartaoDaDecisao({ ok: false, codigo: "JA_EXECUTADA" }).estado).toBe("aguardando");
    expect(cartaoDaDecisao({ ok: true, codigo: "RECUSADA" }).estado).toBe("aguardando");
  });

  it("proposta trocada por outra mais nova vira 'substituida' só no cartão que ainda esperava", () => {
    const msgs = [
      {
        acoes: [
          { proposta_id: "a", estado: "aguardando" },
          { proposta_id: "b", estado: "concluida" },
        ],
      },
      { acoes: [{ proposta_id: "c", estado: "aguardando" }] },
      { papel: "usuario" },
    ];
    const r = marcarSubstituidas(msgs, ["a", "b"]);
    expect(r[0].acoes.map((x) => x.estado)).toEqual(["substituida", "concluida"]);
    expect(r[1]).toBe(msgs[1]);
    expect(marcarSubstituidas(msgs, [])).toBe(msgs);
  });

  it("ao restaurar a sessão, 'executando' volta a 'aguardando'", () => {
    expect(cartaoRestaurado({ estado: "executando", proposta_id: "x" })).toEqual({
      estado: "aguardando",
      proposta_id: "x",
    });
    expect(cartaoRestaurado({ estado: "concluida" })).toEqual({ estado: "concluida" });
  });
});

describe("cartaoComEstadoDoServidor (Fase 3 da tela ARION)", () => {
  const AGORA = Date.parse("2026-12-22T15:00:00Z");
  const FUTURO = new Date(AGORA + 60000).toISOString();
  const PASSADO = new Date(AGORA - 60000).toISOString();
  const cartao = (extra) => ({
    proposta_id: "p",
    estado: "aguardando",
    expira_em: FUTURO,
    ...extra,
  });
  const c = (a, l) => cartaoComEstadoDoServidor(a, l, AGORA);

  it("sem linha, mantém o mesmo objeto", () => {
    const a = cartao();
    expect(c(a, undefined)).toBe(a);
    expect(c(a, null)).toBe(a);
    expect(cartaoComEstadoDoServidor(a, undefined)).toBe(a);
  });

  it("estado final do servidor vence o da tela", () => {
    for (const estado of ["concluida", "falhou", "recusada", "expirada", "substituida"]) {
      const r = c(cartao({ estado: "executando", resultado: "x", erro: "y" }), {
        estado,
        expira_em: FUTURO,
      });
      expect(r.estado).toBe(estado);
      expect(r.resultado).toBeNull();
      expect(r.replay).toBe(false);
      expect(r.proposta_id).toBe("p");
    }
    expect(c(cartao(), { estado: "falhou", motivo: "Sem vaga." }).erro).toBe("Sem vaga.");
    expect(c(cartao(), { estado: "falhou" }).erro).toBeNull();
    expect(c(cartao(), { estado: "concluida", motivo: "m" }).erro).toBeNull();
  });

  it("o mesmo estado final não mexe no cartão (guarda o resultado)", () => {
    const a = cartao({ estado: "concluida", resultado: "Feito." });
    expect(c(a, { estado: "concluida" })).toBe(a);
  });

  it("aguardando vencida vira expirada", () => {
    const r = c(cartao({ resultado: "x" }), { estado: "aguardando", expira_em: PASSADO });
    expect(r).toMatchObject({
      estado: "expirada",
      resultado: null,
      erro: null,
      expira_em: PASSADO,
    });
    expect(c(cartao({ expira_em: PASSADO }), { estado: "aguardando" }).estado).toBe("expirada");
    expect(
      c(cartao({ expira_em: PASSADO }), { estado: "aguardando", expira_em: FUTURO }).estado,
    ).toBe("aguardando");
  });

  it("aguardando válida mantém; validade nova do servidor é aplicada", () => {
    const a = cartao();
    expect(c(a, { estado: "aguardando", expira_em: FUTURO })).toBe(a);
    expect(c(a, { estado: "aguardando" })).toBe(a);
    const depois = new Date(AGORA + 120000).toISOString();
    expect(c(a, { estado: "aguardando", expira_em: depois })).toEqual({ ...a, expira_em: depois });
    const exec = cartao({ estado: "executando" });
    expect(c(exec, { estado: "aguardando", expira_em: FUTURO })).toBe(exec);
  });

  it("nunca volta de terminal para aguardando", () => {
    for (const estado of ["concluida", "falhou", "recusada", "expirada", "substituida"]) {
      const a = cartao({ estado });
      expect(c(a, { estado: "aguardando", expira_em: FUTURO })).toBe(a);
      expect(c(a, { estado: "aguardando", expira_em: PASSADO })).toBe(a);
    }
  });
});
