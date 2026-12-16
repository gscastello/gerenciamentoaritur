-- #759: a tabela de bairro guarda só o bairro. Uma sugestão do bot aceita no app gravou um endereço
-- inteiro ("rua, bairro, cidade") como bairro. Vale para todo caminho de escrita; o que já existe fica.
create or replace function public.fn_nome_de_bairro_valido(p_nome text) returns boolean
language sql immutable set search_path to 'public', 'pg_temp' as $$
  select coalesce(p_nome, '') !~* '(,|(^|[\s(])(rua|r\.|avenida|av\.?|travessa)([\s)]|$)|pirapemas|cantanhede|bacabeira|miranda do norte|mat[oõ]es|entroncamento|campestre|palmeiral|periz)'
$$;
revoke execute on function public.fn_nome_de_bairro_valido(text) from public, anon;
grant execute on function public.fn_nome_de_bairro_valido(text) to authenticated, service_role;

create or replace function public.fn_barrar_endereco_como_bairro() returns trigger
language plpgsql set search_path to 'public', 'pg_temp' as $$
begin
  if fn_nome_de_bairro_valido(new.neighborhood)
     -- nome que já está na tabela continua aceitando mudança de preço (o upsert passa por aqui)
     or exists (select 1 from neighborhood_pricing n where n.neighborhood = new.neighborhood) then
    return new;
  end if;
  raise exception 'Isso é um endereço, não um bairro: informe só o nome do bairro de São Luís.' using errcode = 'check_violation';
end $$;
revoke execute on function public.fn_barrar_endereco_como_bairro() from public, anon, authenticated;

drop trigger if exists trg_bairro_so_bairro on public.neighborhood_pricing;
create trigger trg_bairro_so_bairro before insert or update of neighborhood on public.neighborhood_pricing
  for each row execute function public.fn_barrar_endereco_como_bairro();

-- a sugestão de preço com endereço no lugar do bairro nem é proposta
create or replace function public.fn_ignorar_sugestao_de_endereco() returns trigger
language plpgsql set search_path to 'public', 'pg_temp' as $$
begin
  if new.tipo = 'bairro' and not fn_nome_de_bairro_valido(new.origem) then
    return null;
  end if;
  return new;
end $$;
revoke execute on function public.fn_ignorar_sugestao_de_endereco() from public, anon, authenticated;

drop trigger if exists trg_sugestao_so_bairro on public.bot_price_suggestions;
create trigger trg_sugestao_so_bairro before insert on public.bot_price_suggestions
  for each row execute function public.fn_ignorar_sugestao_de_endereco();
