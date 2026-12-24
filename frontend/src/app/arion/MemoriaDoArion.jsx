// Memória do Arion (issue #841, passo 4.10): folha que lista o que a administração pediu para ele lembrar.
// Só leitura: "Corrigir", "Esquecer" e "Lembrar algo" preenchem a entrada do Arion com o pedido e fecham a
// folha; quem grava é a proposta confirmada no cartão (database/207), como em toda operação.
import { useState } from "react";
import { variaveisCss } from "../../domain/arionPaleta.js";
import {
  CATEGORIAS,
  ESTADOS,
  PEDIDO_LEMBRAR,
  aceitaPedido,
  filtrarMemorias,
  pedidoDeCorrecao,
  pedidoDeEsquecer,
  podeMexerNaMemoria,
  relevanciaEmPalavras,
  rotuloDaCategoria,
  rotuloDaOrigem,
  rotuloDoEscopo,
  rotuloDoEstado,
  textoDaMemoria,
  vigencia,
} from "../../domain/memoria.js";
import { useArionMemoria } from "../../hooks/useArionMemoria.js";
import { FolhaDeBaixo } from "../../ui/FolhaDeBaixo.jsx";
import { Skeleton, Stagger } from "../../ui/motion/index.js";

function Esqueleto() {
  return (
    <output aria-label="Carregando a memória" style={{ display: "grid", gap: 10 }}>
      {[0, 1, 2].map((i) => (
        <div key={i} className="ar-mem-item">
          <Skeleton height={16} width="85%" />
          <Skeleton height={12} width="50%" style={{ marginTop: 8 }} />
        </div>
      ))}
    </output>
  );
}

function Conteudo({ papel, onPedido }) {
  const { memorias, carregando, erro, recarregar } = useArionMemoria();
  const [categoria, setCategoria] = useState("todas");
  const [estado, setEstado] = useState("todos");
  const pode = podeMexerNaMemoria(papel);
  const lista = filtrarMemorias(memorias, { categoria, estado });
  const agora = Date.now();

  if (carregando) return <Esqueleto />;
  if (erro)
    return (
      <div role="alert" className="ar-mem-vazio">
        <p>Não consegui carregar a memória.</p>
        <button type="button" className="ar-botao-2 btn-press" onClick={recarregar}>
          Tentar de novo
        </button>
      </div>
    );

  return (
    <div className="ar-mem">
      {pode && (
        <button
          type="button"
          className="ar-botao-2 btn-press"
          onClick={() => onPedido(PEDIDO_LEMBRAR)}
        >
          Lembrar algo
        </button>
      )}
      <div className="ar-mem-filtros">
        <label className="ar-mem-filtro">
          <span>Categoria</span>
          <select value={categoria} onChange={(e) => setCategoria(e.target.value)}>
            <option value="todas">Todas</option>
            {Object.entries(CATEGORIAS).map(([k, nome]) => (
              <option key={k} value={k}>
                {nome}
              </option>
            ))}
          </select>
        </label>
        <label className="ar-mem-filtro">
          <span>Estado</span>
          <select value={estado} onChange={(e) => setEstado(e.target.value)}>
            <option value="todos">Todos</option>
            {Object.entries(ESTADOS)
              .filter(([k]) => k !== "removida")
              .map(([k, nome]) => (
                <option key={k} value={k}>
                  {nome}
                </option>
              ))}
          </select>
        </label>
      </div>
      {memorias.length === 0 ? (
        <p className="ar-mem-vazio">Nada guardado ainda</p>
      ) : lista.length === 0 ? (
        <p className="ar-mem-vazio">Nenhuma memória com esse filtro</p>
      ) : (
        <Stagger>
          <ul className="ar-mem-lista">
            {lista.map((m) => (
              <li key={m.id} className="ar-mem-item" data-estado={m.estado}>
                <p className="ar-mem-texto">{textoDaMemoria(m)}</p>
                <p className="ar-mem-meta">
                  {rotuloDaCategoria(m.categoria)} · {rotuloDoEstado(m.estado)} ·{" "}
                  {rotuloDoEscopo(m.escopo)}
                </p>
                <p className="ar-mem-meta">
                  {rotuloDaOrigem(m.origem)} · {vigencia(m.expira_em, agora)} ·{" "}
                  {relevanciaEmPalavras(m.relevancia)}
                </p>
                {pode && aceitaPedido(m) && (
                  <div className="ar-mem-acoes">
                    <button
                      type="button"
                      className="ar-botao-2 btn-press"
                      onClick={() => onPedido(pedidoDeCorrecao(m))}
                    >
                      Corrigir
                    </button>
                    <button
                      type="button"
                      className="ar-botao-2 btn-press"
                      onClick={() => onPedido(pedidoDeEsquecer(m))}
                    >
                      Esquecer
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </Stagger>
      )}
    </div>
  );
}

export default function MemoriaDoArion({ aberta, onFechar, papel, onPedido }) {
  return (
    <FolhaDeBaixo
      aberta={aberta}
      onFechar={onFechar}
      titulo="Memória do Arion"
      testId="arion-memoria"
    >
      <div
        className="arion-tela ar-mem-folha"
        style={{ ...variaveisCss(), background: "var(--arion-superficie)" }}
      >
        <Conteudo
          papel={papel}
          onPedido={(texto) => {
            onPedido(texto);
            onFechar();
          }}
        />
      </div>
    </FolhaDeBaixo>
  );
}
