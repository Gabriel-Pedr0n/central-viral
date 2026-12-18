# Backup do banco: configurar, conferir e restaurar

O backup roda no GitHub Actions (`.github/workflows/backup.yml`). Cada execução gera:

| Arquivo (artefato) | O que tem | Guardado por |
|---|---|---|
| `backup-essencial-AAAA-MM-DD` | seus dados (produções, canais, Fila, Oráculo, Carteira, Biblioteca, Bíblias, fórmulas, fichas DNA, especialistas, ideias, cache de IA, settings) + `usuarios.csv` (só id, e-mail e data, sem senha) + `contagens.json` (só números) | 90 dias |
| `backup-completo-AAAA-MM-DD` | todo o esquema `public`, inclusive os dados da coleta (vídeos, canais, leituras) | 30 dias |

Os arquivos saem **criptografados com age** para duas chaves públicas (`backup/recipients.txt`): a sua (a privada fica só com você, fora do GitHub) e a chave do teste (a privada fica no Secret `AGE_TEST_KEY`, só para o teste de restauração de domingo). Nada fica aberto: os arquivos sem criptografia são apagados (`shred`) antes do envio. Não entram: arquivos do Storage (imagens, áudios, vídeos) e chaves.

---

## 1. Configurar (uma vez)

### 1.1 Instalar o age no seu PC (Windows)
No PowerShell:
```powershell
winget install --id FiloSottile.age
```
Feche e abra o PowerShell de novo.

### 1.2 Gerar as duas chaves
Escolha uma pasta segura FORA do repositório (ex.: um pendrive ou `C:\Users\<você>\Documents\chaves`):
```powershell
mkdir C:\Users\$env:USERNAME\Documents\chaves -Force
age-keygen -o C:\Users\$env:USERNAME\Documents\chaves\central-viral-backup.key
age-keygen -o C:\Users\$env:USERNAME\Documents\chaves\central-viral-teste.key
```
Cada comando mostra uma linha `Public key: age1…`. São as chaves **públicas** (podem ir para o Git).

- `central-viral-backup.key` = **sua chave privada**. Guarde com cuidado (sem ela não dá para abrir os backups). **Nunca** coloque no GitHub.
- `central-viral-teste.key` = chave privada **só do teste**. O conteúdo inteiro dela vai para o Secret `AGE_TEST_KEY` (passo 1.4). Depois você pode apagar este arquivo do PC.

### 1.3 Me mande as DUAS chaves públicas
Copie as duas linhas `age1…` (a sua e a do teste) e me mande. Eu crio `backup/recipients.txt` com elas e faço o commit. (Chave pública não abre nada.)

### 1.4 Criar os Secrets no GitHub
GitHub → repositório `central-viral` → **Settings → Secrets and variables → Actions → New repository secret**:

1. **`SUPABASE_DB_URL`**: no Supabase, abra o projeto → botão **Connect** (no topo da página do projeto) → aba **Connection String** → tipo **URI** → em *Method* escolha **Session pooler** (porta **5432**). Copie a string `postgresql://postgres.hsfpmimffnwzvnajkxkm:[YOUR-PASSWORD]@aws-…pooler.supabase.com:5432/postgres` e troque `[YOUR-PASSWORD]` pela senha do banco **você mesmo**, direto no campo do Secret. (Use o Session pooler porque o GitHub Actions é IPv4 e a conexão direta pode ser só IPv6.) Se não lembrar a senha: Supabase → Project Settings → Database → *Reset database password* (isso muda a senha do banco; o portal e as Edge Functions não usam essa senha).
2. **`AGE_TEST_KEY`**: abra `central-viral-teste.key` no Bloco de Notas, copie **tudo** (as 3 linhas, inclusive `AGE-SECRET-KEY-…`) e cole como valor.

### 1.5 Primeiro teste (manual)
GitHub → **Actions → Backup do banco → Run workflow** (deixe "Rodar também o teste de restauração" marcado). Depois de verde, eu confiro o resultado com você (tamanho, tabelas e contagens; nenhum dado aparece no log). Só então o agendamento diário é ligado (tirar o `#` das linhas `schedule` no `backup.yml`).

---

## 2. Conferir se está rodando
- Portal → Configurações/Carteira: "Último backup" (depois da tabela `backup_runs`).
- GitHub → Actions → Backup do banco: cada execução com ✓ ou ✗; os artefatos ficam no fim da página da execução.

---

## 3. Restaurar (passo a passo)

> Regra: **primeiro restaurar num banco de teste**, conferir, e só depois (se precisar mesmo) trazer dados para o Supabase de verdade, **sem apagar nada**.

### 3.1 Baixar
GitHub → Actions → Backup do banco → abra a execução do dia → em **Artifacts** baixe `backup-essencial-…` (ou `backup-completo-…`). Vem um `.zip`; extraia numa pasta fora do repositório.

### 3.2 Descriptografar (PowerShell)
```powershell
cd <pasta onde extraiu>
age -d -i C:\Users\$env:USERNAME\Documents\chaves\central-viral-backup.key -o essencial.sql.gz essencial.sql.gz.age
age -d -i C:\Users\$env:USERNAME\Documents\chaves\central-viral-backup.key -o usuarios.csv.gz usuarios.csv.gz.age
```
(Para descompactar o `.gz` no Windows: `tar -xzf` não serve para .gz solto; use 7-Zip, ou no Git Bash: `gunzip essencial.sql.gz`.)

### 3.3 Conferir num Postgres de teste (nada no Supabase)
Opção mais simples, com Docker Desktop:
```powershell
docker run --name pg-teste -e POSTGRES_PASSWORD=teste -p 5433:5432 -d postgres:17
```
No Git Bash (precisa do `psql`; vem com o instalador do PostgreSQL):
```bash
psql postgresql://postgres:teste@localhost:5433/postgres -c "create role anon; create role authenticated; create role service_role; create schema auth; create schema private; create table auth.users (id uuid primary key, email text, created_at timestamptz); create function auth.uid() returns uuid language sql as 'select null::uuid'; create function auth.role() returns text language sql as 'select null::text'; create function private.is_admin() returns boolean language sql as 'select false';"
psql postgresql://postgres:teste@localhost:5433/postgres -f essencial.sql
psql postgresql://postgres:teste@localhost:5433/postgres -c "select count(*) from public.productions"
```
Compare com `contagens.json`. Ao terminar: `docker rm -f pg-teste` (apaga só o banco de teste).

### 3.4 Trazer dados de volta para o Supabase (só se precisar)
**Não rode o arquivo inteiro no Supabase** (ele recria tabelas). O caminho seguro é tabela por tabela, só acrescentando o que faltar:
1. No Postgres de teste, exporte só a tabela: `\copy public.productions to 'productions.csv' csv header`.
2. Me peça a restauração: eu escrevo o SQL (tabela temporária + `insert … select … on conflict (id) do nothing`), mostro antes e você aprova. Nada é apagado nem sobrescrito; substituir dados existentes só com a sua aprovação explícita.

### 3.5 Se o Supabase inteiro sumir
Crie um projeto novo no Supabase, aplique as migrations de `supabase/migrations/` em ordem (eu faço com você) e depois traga os dados como em 3.4 a partir do backup **completo**. Os usuários precisam ser recriados no Auth (o `usuarios.csv` serve para religar os `user_id`).
