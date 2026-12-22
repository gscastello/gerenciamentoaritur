// Boas-vindas da tela ARION (issue #841, passo 3.3): personagem grande, saudação do momento, mensagem
// inicial e sugestões. Só aparece com a conversa vazia. Sugestão que termina em "completar" vai para a
// entrada (a pessoa termina de escrever); as outras são enviadas. Financeiro nunca recebe sugestão de gravar.
import { saudacaoContextual, sugestoesDoMomento } from "../../domain/arion.js";
import { FadeIn, Stagger } from "../../ui/motion/index.js";
import Personagem from "./Personagem.jsx";

export default function BoasVindas({
  nome,
  papel,
  pendencias = 0,
  propostasAbertas = 0,
  hora,
  onSugestao,
  onPreencher,
}) {
  const sugestoes = sugestoesDoMomento({ papel, hora, pendencias });
  return (
    <FadeIn>
      <section className="ar-boasvindas" aria-label="Boas-vindas do Arion">
        <Personagem estado="ocioso" tamanho="grande" />
        <h3 className="ar-saudacao">
          {saudacaoContextual({ nome, hora, propostasAbertas, pendencias })}
        </h3>
        <p className="ar-mensagem">
          Sou o Arion. Escreva ou fale o que precisa: eu consulto, preparo a operação e só executo
          depois que você confirmar.
        </p>
        <Stagger className="ar-sugestoes">
          {sugestoes.map((s) => (
            <button
              key={s.rotulo}
              type="button"
              className="ar-sugestao btn-press"
              onClick={() => (s.completar ? onPreencher?.(s.texto) : onSugestao?.(s.texto))}
            >
              {s.rotulo}
            </button>
          ))}
        </Stagger>
      </section>
    </FadeIn>
  );
}
