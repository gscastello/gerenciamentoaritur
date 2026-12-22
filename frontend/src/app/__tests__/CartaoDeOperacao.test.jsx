import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import CartaoDeOperacao, { linhasDaProposta } from "../arion/CartaoDeOperacao.jsx";
import Conversa from "../arion/Conversa.jsx";

const FUTURO = new Date(Date.now() + 600_000).toISOString();
const acao = (o = {}) => ({
  id: "p1",
  proposta_id: "p1",
  tipo: "mudar",
  estado: "aguardando",
  expira_em: FUTURO,
  descricao: "Mudar Volta 10/11, 1 passagem → embarque Rua A",
  ...o,
});
const cb = () => ({ onConfirmar: vi.fn(), onCorrigir: vi.fn(), onCancelar: vi.fn() });

describe("CartaoDeOperacao", () => {
  it("em aguardando válida mostra Confirmar, Corrigir e Cancelar ligados", () => {
    render(<CartaoDeOperacao acao={acao()} {...cb()} />);
    for (const n of ["Confirmar", "Corrigir", "Cancelar"])
      expect(screen.getByRole("button", { name: n })).toBeEnabled();
    expect(screen.getByText("Aguardando confirmação")).toBeInTheDocument();
    expect(screen.getByText("Operação administrativa")).toBeInTheDocument();
  });

  it("Corrigir só chama onCorrigir; Cancelar chama onCancelar; Confirmar chama onConfirmar", () => {
    const f = cb();
    const a = acao();
    render(<CartaoDeOperacao acao={a} {...f} />);
    fireEvent.click(screen.getByRole("button", { name: "Corrigir" }));
    expect(f.onCorrigir).toHaveBeenCalledWith(a);
    expect(f.onConfirmar).not.toHaveBeenCalled();
    expect(f.onCancelar).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(f.onCancelar).toHaveBeenCalledWith(a);
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    expect(f.onConfirmar).toHaveBeenCalledWith(a);
  });

  it("executando mostra progresso e desabilita tudo", () => {
    render(<CartaoDeOperacao acao={acao({ estado: "executando" })} {...cb()} />);
    expect(screen.getByRole("progressbar")).toBeInTheDocument();
    for (const b of screen.getAllByRole("button")) expect(b).toBeDisabled();
  });

  it.each(["concluida", "falhou", "recusada", "substituida", "expirada"])(
    "estado terminal %s não tem botões",
    (estado) => {
      render(<CartaoDeOperacao acao={acao({ estado })} {...cb()} />);
      expect(screen.queryByRole("button")).toBeNull();
    },
  );

  it("aguardando vencida vira expirada, sem botões e com texto legível", () => {
    const vencida = acao({ expira_em: new Date(Date.now() - 1000).toISOString() });
    render(<CartaoDeOperacao acao={vencida} {...cb()} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText(/A proposta expirou/)).toBeInTheDocument();
  });

  it("recusada diz que nada foi alterado", () => {
    render(<CartaoDeOperacao acao={acao({ estado: "recusada" })} {...cb()} />);
    expect(screen.getByText("Nada foi alterado.")).toBeInTheDocument();
  });

  it("erro do servidor aparece no cartão e o botão vira Tentar de novo", () => {
    render(<CartaoDeOperacao acao={acao({ erro: "Não consegui gravar." })} {...cb()} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Não consegui gravar.");
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeInTheDocument();
  });

  it("separa Atual e Novo e mostra o valor pedido e a origem de ensino", () => {
    render(<CartaoDeOperacao acao={acao({ tipo: "ensinar", valor_solicitado: 25.5 })} {...cb()} />);
    expect(screen.getByText("Atual")).toBeInTheDocument();
    expect(screen.getByText("Novo")).toBeInTheDocument();
    expect(screen.getByText(/R\$ 25,5/)).toBeInTheDocument();
    expect(screen.getAllByText("Ensino do Arion")).toHaveLength(2);
  });

  it("todo botão tem btn-press e altura mínima de 44px", () => {
    render(<CartaoDeOperacao acao={acao()} {...cb()} />);
    for (const b of screen.getAllByRole("button")) {
      expect(b.className).toContain("btn-press");
      expect(b.className).toContain("min-h-[44px]");
    }
  });
});

describe("linhasDaProposta", () => {
  it("lê rótulo: valor e linhas extras", () => {
    expect(linhasDaProposta("Passageiro: Ana\nEmbarque: Rua B\nsem rótulo")).toEqual([
      { rotulo: "Passageiro", valor: "Ana" },
      { rotulo: "Embarque", valor: "Rua B" },
      { rotulo: "Detalhe", valor: "sem rótulo" },
    ]);
  });
  it("texto vazio não gera linhas", () => {
    expect(linhasDaProposta("")).toEqual([]);
  });
});

describe("Conversa", () => {
  it("mostra a fala, a resposta e o cartão no ponto da fala", () => {
    const mensagens = [
      { id: "1", papel: "usuario", texto: "Mude o embarque" },
      { id: "2", papel: "assistente", texto: "Encontrei a reserva.", acoes: [acao()] },
    ];
    render(<Conversa mensagens={mensagens} {...cb()} />);
    expect(screen.getByRole("log")).toBeInTheDocument();
    expect(screen.getByText("Mude o embarque")).toBeInTheDocument();
    expect(screen.getByText("Encontrei a reserva.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Confirmar" })).toBeInTheDocument();
  });
});
