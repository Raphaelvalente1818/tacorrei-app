-- 0122 — COMPLETAR O CADASTRO NA FICHA: caminhão (RENAVAM, chassi, ano, modelo, RNTRC)
--        e proprietário (CPF/CNPJ, cidade/UF, endereço, CEP, e-mail) (22/12)
--
-- Raphael, depois da venda do FVV3C66: "agora ela quer cadastrar o Renavam e demais
-- informações do caminhão... e do proprietário".
--
-- Até aqui o cadastro só se completava em dois lugares: o modal do Aferido (CPF/CNPJ,
-- chassi, telefone confirmado) e o Emitir GRU (CPF/CNPJ, chassi, ano). RENAVAM, modelo,
-- RNTRC, cidade/UF, endereço, CEP e e-mail só entravam pela importação — e um caminhão
-- que acabou de passar pelo balcão (já aferido hoje) não tinha onde ser completado.
--
-- `salvar_cadastro`: uma RPC para a ficha, com as mesmas validações do banco
-- (RENAVAM 11 dígitos, CPF 11 / CNPJ 14, chassi até 23, ano 1950–2100, UF 2 letras,
-- CEP 8 dígitos). Só grava o que vier preenchido (vazio = "não mexe"); o CPF/CNPJ
-- NUNCA volta para a tela (regra 0097: `documento` só no servidor) — a ficha sabe só
-- se está preenchido pelo `cadastro.faltando`. Fica no histórico quais campos
-- mudaram (sem os valores do documento). Não pontua: o ponto de balcão é do Aferido.

create or replace function public.salvar_cadastro(
  p_lead uuid,
  p_documento text default null,
  p_renavam text default null,
  p_chassi text default null,
  p_ano_fabricacao integer default null,
  p_modelo text default null,
  p_rntrc text default null,
  p_cidade text default null,
  p_uf text default null,
  p_endereco text default null,
  p_cep text default null,
  p_email text default null)
returns jsonb
language plpgsql security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_unidade uuid; v_doc text; v_ren text; v_chassi text; v_uf text; v_cep text; v_email text;
  v_modelo text; v_rntrc text; v_cidade text; v_end text; v_mud text := ''; c public.caminhoneiros;
begin
  if not public.is_equipe_ativa() then raise exception 'acesso negado'; end if;
  select x.unidade_id into v_unidade from public.caminhoneiros x where x.id = p_lead;
  if v_unidade is null then raise exception 'lead nao encontrado'; end if;
  if not (public.is_admin() or v_unidade = public.unidade_do_usuario()) then raise exception 'acesso negado'; end if;

  v_doc := nullif(regexp_replace(coalesce(p_documento,''), '\D', '', 'g'), '');
  if v_doc is not null and v_doc !~ '^([0-9]{11}|[0-9]{14})$' then raise exception 'CPF deve ter 11 digitos e CNPJ 14'; end if;
  v_ren := nullif(regexp_replace(coalesce(p_renavam,''), '\D', '', 'g'), '');
  if v_ren is not null and v_ren !~ '^[0-9]{11}$' then raise exception 'RENAVAM deve ter 11 digitos (confira no CRLV)'; end if;
  v_chassi := nullif(upper(regexp_replace(coalesce(p_chassi,''), '\s', '', 'g')), '');
  if v_chassi is not null and length(v_chassi) > 23 then raise exception 'chassi com mais de 23 caracteres'; end if;
  if p_ano_fabricacao is not null and p_ano_fabricacao not between 1950 and 2100 then raise exception 'ano de fabricacao invalido'; end if;
  v_uf := nullif(upper(btrim(coalesce(p_uf,''))), '');
  if v_uf is not null and v_uf !~ '^[A-Z]{2}$' then raise exception 'UF deve ter 2 letras'; end if;
  v_cep := nullif(regexp_replace(coalesce(p_cep,''), '\D', '', 'g'), '');
  if v_cep is not null and v_cep !~ '^[0-9]{8}$' then raise exception 'CEP deve ter 8 digitos'; end if;
  v_email := nullif(lower(btrim(coalesce(p_email,''))), '');
  if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'e-mail invalido'; end if;
  v_modelo := nullif(btrim(coalesce(p_modelo,'')), '');
  v_rntrc  := nullif(regexp_replace(coalesce(p_rntrc,''), '\D', '', 'g'), '');
  v_cidade := nullif(btrim(coalesce(p_cidade,'')), '');
  v_end    := nullif(btrim(coalesce(p_endereco,'')), '');

  update public.caminhoneiros
     set documento      = coalesce(v_doc, documento),
         renavam        = coalesce(v_ren, renavam),
         chassi         = coalesce(v_chassi, chassi),
         ano_fabricacao = coalesce(p_ano_fabricacao::smallint, ano_fabricacao),
         modelo_veiculo = coalesce(v_modelo, modelo_veiculo),
         rntrc          = coalesce(v_rntrc, rntrc),
         cidade         = coalesce(v_cidade, cidade),
         uf             = coalesce(v_uf, uf),
         endereco       = coalesce(v_end, endereco),
         cep            = coalesce(v_cep, cep),
         email          = coalesce(v_email, email),
         updated_at     = now()
   where id = p_lead
   returning * into c;

  if v_doc    is not null then v_mud := v_mud || 'CPF/CNPJ, '; end if;
  if v_ren    is not null then v_mud := v_mud || 'RENAVAM, '; end if;
  if v_chassi is not null then v_mud := v_mud || 'chassi, '; end if;
  if p_ano_fabricacao is not null then v_mud := v_mud || 'ano, '; end if;
  if v_modelo is not null then v_mud := v_mud || 'modelo, '; end if;
  if v_rntrc  is not null then v_mud := v_mud || 'RNTRC, '; end if;
  if v_cidade is not null or v_uf is not null then v_mud := v_mud || 'cidade/UF, '; end if;
  if v_end    is not null then v_mud := v_mud || 'endereço, '; end if;
  if v_cep    is not null then v_mud := v_mud || 'CEP, '; end if;
  if v_email  is not null then v_mud := v_mud || 'e-mail, '; end if;
  if v_mud <> '' then
    insert into public.ligacoes (caminhoneiro_id, unidade_id, operador_id, canal, resultado, notas)
    values (p_lead, v_unidade, auth.uid(), 'sistema', 'atualizacao',
            'Cadastro completado na ficha: ' || rtrim(v_mud, ', '));
  end if;

  return (to_jsonb(c) - 'documento') || jsonb_build_object('cadastro', public.cadastro_do_lead(c.id));
end $function$;

revoke all on function public.salvar_cadastro(uuid, text, text, text, integer, text, text, text, text, text, text, text) from public, anon;
grant execute on function public.salvar_cadastro(uuid, text, text, text, integer, text, text, text, text, text, text, text) to authenticated, service_role;
