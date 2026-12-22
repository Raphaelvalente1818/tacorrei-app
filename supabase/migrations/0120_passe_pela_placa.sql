-- 0120 — PASSE PELA PLACA: quem acha o caminhão pela placa completa pode abrir a ficha (22/12)
--
-- Raphael: "quando a Fernanda digita uma placa e acha o lead, ele vem mas não deixa
-- editar — podemos dar a possibilidade de alteração nesse momento?"
--
-- O que acontecia: a busca por placa completa (`buscar_por_placa`) alcança a base
-- inteira da unidade — é a porta estreita e registrada (uma placa por vez, trilha em
-- `acessos_lead`) — mas a régua de leitura (`pode_ler_lead`) não deixava a operadora
-- LER o caminhão fora da faixa dela (vence em 2 anos, sem data, vencido há mais de 12
-- meses). O cartão "fora da fila" só oferecia o botão Aferido; a ficha não abria, e um
-- update direto também não passava (o RLS de UPDATE exige a linha visível no SELECT).
--
-- Regra nova: achar pela placa completa concede um PASSE — leitura daquele caminhão,
-- para aquele usuário, por `unidades.passe_placa_horas` (12 h). Com o passe a ficha
-- abre e tudo que a unidade já pode fazer funciona (corrigir cadastro, chassi, telefone,
-- registrar ligação, Aferido, GRU). O passe NÃO coloca o caminhão na fila (a fila tem
-- régua própria) e não vale para a lista: continua uma placa por vez, com trilha.
-- Admin geral não precisa (já vê tudo).

alter table public.unidades
  add column if not exists passe_placa_horas integer not null default 12;

comment on column public.unidades.passe_placa_horas is
  'Por quantas horas quem achou um caminhao pela placa completa pode abrir a ficha dele, mesmo fora da regua.';

-- Tabela nasce fechada: só as funções (security definer) escrevem e leem.
create table if not exists public.passes_placa (
  id bigserial primary key,
  user_id uuid not null references public.equipe(user_id) on delete cascade,
  caminhoneiro_id uuid not null references public.caminhoneiros(id) on delete cascade,
  unidade_id uuid not null references public.unidades(id),
  concedido_em timestamptz not null default now()
);
alter table public.passes_placa enable row level security;
revoke all on table public.passes_placa from anon, authenticated;
create index if not exists passes_placa_user_lead_idx on public.passes_placa (user_id, caminhoneiro_id, concedido_em desc);

create or replace function public.tem_passe(p_lead uuid)
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
      from public.passes_placa p
      join public.unidades u on u.id = p.unidade_id
     where p.user_id = auth.uid()
       and p.caminhoneiro_id = p_lead
       and p.concedido_em >= now() - make_interval(hours => coalesce(u.passe_placa_horas, 12))
  );
$$;
revoke all on function public.tem_passe(uuid) from public, anon;
grant execute on function public.tem_passe(uuid) to authenticated, service_role;

-- O passe é concedido na própria busca por placa (que já fica na trilha de acessos).
do $$
declare v_def text; v_velho text; v_novo text;
begin
  select pg_get_functiondef(p.oid) into v_def
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'buscar_por_placa';
  if v_def is null then raise exception 'buscar_por_placa nao encontrada'; end if;

  v_velho := $a$  perform public.registrar_acesso('placa',$a$;
  v_novo  := $a$  -- 0120 — achou pela placa completa: passe para abrir a ficha por algumas horas
  if v_lead is not null and not public.is_admin() then
    insert into public.passes_placa (user_id, caminhoneiro_id, unidade_id)
    values (auth.uid(), (v_lead->>'id')::uuid, (v_lead->>'unidade_id')::uuid);
  end if;

  perform public.registrar_acesso('placa',$a$;
  if position(v_velho in v_def) = 0 then raise exception 'o registro de acesso nao foi encontrado'; end if;
  execute replace(v_def, v_velho, v_novo);
end $$;

-- Leitura por passe: política permissiva ao lado da régua (OR), sem mexer na existente.
do $$
begin
  if not exists (select 1 from pg_policies where tablename = 'caminhoneiros' and policyname = 'caminhoneiros: le por passe') then
    create policy "caminhoneiros: le por passe" on public.caminhoneiros
      for select using (public.tem_passe(id));
  end if;
end $$;

-- A ficha (obter_lead) e a GRU (dados_gru) aceitam o passe.
do $$
declare v_def text; v_velho text; v_novo text;
begin
  select pg_get_functiondef(p.oid) into v_def
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'obter_lead';
  if v_def is null then raise exception 'obter_lead nao encontrada'; end if;
  v_velho := $a$  where c.id = p_id
    and public.pode_ler_lead(c.unidade_id, c.tem_tacografo, c.data_ultima_afericao, c.empresa_id);$a$;
  v_novo  := $a$  where c.id = p_id
    and (public.pode_ler_lead(c.unidade_id, c.tem_tacografo, c.data_ultima_afericao, c.empresa_id)
         or public.tem_passe(c.id));  -- 0120$a$;
  if position(v_velho in v_def) = 0 then raise exception 'a regua de obter_lead nao foi encontrada'; end if;
  execute replace(v_def, v_velho, v_novo);

  select pg_get_functiondef(p.oid) into v_def
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'dados_gru';
  if v_def is null then raise exception 'dados_gru nao encontrada'; end if;
  v_velho := $a$  if not public.pode_ler_lead(c.unidade_id, c.tem_tacografo, c.data_ultima_afericao, c.empresa_id) then$a$;
  v_novo  := $a$  if not (public.pode_ler_lead(c.unidade_id, c.tem_tacografo, c.data_ultima_afericao, c.empresa_id)
             or public.tem_passe(c.id)) then  -- 0120$a$;
  if position(v_velho in v_def) = 0 then raise exception 'a regua de dados_gru nao foi encontrada'; end if;
  execute replace(v_def, v_velho, v_novo);
end $$;
