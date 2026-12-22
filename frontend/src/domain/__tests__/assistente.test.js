import { describe, expect, it } from "vitest";
import {
  cartaoDaDecisao,
  cartaoRestaurado,
  estadoDoCartao,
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

  it("a resposta do servidor decide o estado do cartão", () => {
    expect(cartaoDaDecisao({ ok: true, codigo: "CONCLUIDA", mensagem: "Feito." })).toEqual({
      estado: "concluida",
      resultado: "Feito.",
      replay: false,
    });
    expect(cartaoDaDecisao({ ok: true, replay: true, mensagem: "Reserva lançada." })).toMatchObject(
      {
        estado: "concluida",
        replay: true,
      },
    );
    expect(cartaoDaDecisao({ ok: false, codigo: "JA_EXECUTADA" })).toMatchObject({
      estado: "concluida",
      replay: true,
    });
    expect(cartaoDaDecisao({ ok: true, codigo: "RECUSADA" }).estado).toBe("recusada");
    expect(cartaoDaDecisao({ ok: false, codigo: "EXPIRADA" }).estado).toBe("expirada");
    expect(cartaoDaDecisao({ ok: false, codigo: "SUBSTITUIDA" }).estado).toBe("substituida");
    expect(cartaoDaDecisao({ ok: false, codigo: "FALHOU" }).estado).toBe("falhou");
    expect(cartaoDaDecisao({ ok: false, codigo: "INTERROMPIDA" }).estado).toBe("falhou");
    expect(cartaoDaDecisao({ ok: false }).estado).toBe("falhou");
  });

  it("ao restaurar a sessão, 'executando' volta a 'aguardando'", () => {
    expect(cartaoRestaurado({ estado: "executando", proposta_id: "x" })).toEqual({
      estado: "aguardando",
      proposta_id: "x",
    });
    expect(cartaoRestaurado({ estado: "concluida" })).toEqual({ estado: "concluida" });
  });
});
