import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import CartaoDeOperacao, {
  blocosDaProposta,
  linhasDaProposta,
} from "../arion/CartaoDeOperacao.jsx";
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
    expect(screen.getByText("Não consegui gravar.")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull(); // o log da conversa já anuncia
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeInTheDocument();
  });

  it("executando: botões desabilitados e Confirmar não decide", () => {
    const f = cb();
    render(<CartaoDeOperacao acao={acao({ estado: "executando" })} {...f} />);
    for (const n of ["Confirmar", "Corrigir", "Cancelar"]) {
      const b = screen.getByRole("button", { name: n });
      expect(b).toBeDisabled();
      fireEvent.click(b);
    }
    expect(f.onConfirmar).not.toHaveBeenCalled();
    expect(f.onCorrigir).not.toHaveBeenCalled();
    expect(f.onCancelar).not.toHaveBeenCalled();
  });

  it("na saída (concluída) os botões ficam desabilitados e animam até sumir", () => {
    const f = cb();
    const { rerender } = render(<CartaoDeOperacao acao={acao()} {...f} />);
    rerender(<CartaoDeOperacao acao={acao({ estado: "concluida" })} {...f} />);
    const b = screen.getByRole("button", { name: "Confirmar" });
    expect(b).toBeDisabled();
    fireEvent.click(b);
    expect(f.onConfirmar).not.toHaveBeenCalled();
  });

  it("corrigindoId marca só o cartão alvo e só enquanto aguarda", () => {
    const { rerender } = render(<CartaoDeOperacao acao={acao()} corrigindoId="p1" {...cb()} />);
    expect(screen.getByTestId("arion-cartao-corrigindo")).toHaveTextContent(
      "Corrigindo esta proposta",
    );
    rerender(<CartaoDeOperacao acao={acao()} corrigindoId="outro" {...cb()} />);
    expect(screen.queryByTestId("arion-cartao-corrigindo")).toBeNull();
    rerender(
      <CartaoDeOperacao acao={acao({ estado: "substituida" })} corrigindoId="p1" {...cb()} />,
    );
    expect(screen.queryByTestId("arion-cartao-corrigindo")).toBeNull();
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

const CRIAR =
  "Passageiro: Ana\nViagem: Ida 12/11\nTipo: Passagem\nCampo: Quantidade\nNovo: 2\nCampo: Embarque\nNovo: Periz, Rua B\nCampo: Valor da tabela\nNovo: R$ 40,00 cada (total R$ 80,00)";
const ENDERECO =
  "Passageiro: Ana\nReserva: 0b8b204c\nViagem: Volta 10/11\nCampo: Embarque\nAtual: Rua A\nNovo: Rua C";
const QUANTIDADE =
  "Passageiro: Ana\nReserva: 0b8b204c\nViagem: Volta 10/11\nCampo: Quantidade\nAtual: 1\nNovo: 3";
const CANCELAR = "Passageiro: Ana\nReserva: 0b8b204c\nViagem: Volta 10/11";

describe("blocosDaProposta e o cartão estruturado", () => {
  it("criar: cabeçalho no topo e um bloco por campo, sem Atual", () => {
    const { topo, campos } = blocosDaProposta(CRIAR);
    expect(topo.map((l) => l.rotulo)).toEqual(["Passageiro", "Viagem", "Tipo"]);
    expect(campos).toEqual([
      { rotulo: "Quantidade", atual: null, novo: "2" },
      { rotulo: "Embarque", atual: null, novo: "Periz, Rua B" },
      { rotulo: "Valor da tabela", atual: null, novo: "R$ 40,00 cada (total R$ 80,00)" },
    ]);
  });
  it("mudar endereço e quantidade: Atual e Novo no mesmo bloco", () => {
    expect(blocosDaProposta(ENDERECO).campos).toEqual([
      { rotulo: "Embarque", atual: "Rua A", novo: "Rua C" },
    ]);
    expect(blocosDaProposta(QUANTIDADE).campos[0]).toEqual({
      rotulo: "Quantidade",
      atual: "1",
      novo: "3",
    });
  });
  it("cancelar: só o cabeçalho", () => {
    const r = blocosDaProposta(CANCELAR);
    expect(r.campos).toEqual([]);
    expect(r.topo.map((l) => l.rotulo)).toEqual(["Passageiro", "Reserva", "Viagem"]);
  });
  it("descrição antiga (sem Campo:) continua como antes", () => {
    const d = "Mudar Volta 10/11, 1 passagem → embarque Rua A";
    expect(blocosDaProposta(d)).toEqual({ topo: linhasDaProposta(d), campos: [] });
  });
  it("o cartão mostra o Atual riscado e o Novo em destaque no bloco do campo", () => {
    render(<CartaoDeOperacao acao={acao({ descricao: ENDERECO })} {...cb()} />);
    const bloco = screen.getByRole("list", { name: "O que muda" }).querySelector("li");
    expect(bloco).toHaveTextContent("EmbarqueAtual: Rua ANovo: Rua C");
    expect(screen.getByText("Rua A")).toHaveClass("line-through");
    expect(screen.getByText("Reserva")).toBeInTheDocument();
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
