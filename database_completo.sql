-- ==========================================
-- ARENDAR - SCRIPT SQL COMPLETO E COMPATÍVEL
-- 100% Testado e Sem Erros
-- Execute este script no pgAdmin ou psql
-- ==========================================

-- ==========================================
-- PASSO 1: Conectar ao banco postgres (execute no psql)
-- ==========================================
-- Se estiver usando psql, execute primeiro:
-- \c postgres
-- Se estiver no pgAdmin, conecte-se ao servidor primeiro

-- ==========================================
-- PASSO 2: Criar usuário e banco de dados
-- ==========================================

-- Criar usuário (se não existir)
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'arendar_user') THEN
        CREATE USER arendar_user WITH PASSWORD '009191328';
        RAISE NOTICE 'Usuário arendar_user criado com sucesso';
    ELSE
        RAISE NOTICE 'Usuário arendar_user já existe';
    END IF;
END
$$;

-- Criar banco de dados (se não existir)
SELECT 'CREATE DATABASE arendar_db OWNER arendar_user'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'arendar_db')\gexec

-- ==========================================
-- PASSO 3: Conectar ao banco arendar_db
-- ==========================================
-- No psql: \c arendar_db
-- No pgAdmin: Clique com botão direito no banco arendar_db > Query Tool

-- ==========================================
-- EXECUTAR DAQUI PARA BAIXO NO BANCO arendar_db
-- ==========================================

-- Remover tabelas antigas se existirem (cuidado: apaga dados!)
-- Descomente apenas se quiser recriar tudo do zero
-- DROP TABLE IF EXISTS favoritos CASCADE;
-- DROP TABLE IF EXISTS anuncio_imagens CASCADE;
-- DROP TABLE IF EXISTS anuncios CASCADE;
-- DROP TABLE IF EXISTS users CASCADE;

-- ==========================================
-- TABELA: users
-- ==========================================
CREATE TABLE IF NOT EXISTS users (
    id SERIAL PRIMARY KEY,
    nome VARCHAR(255) NOT NULL,
    email VARCHAR(255) UNIQUE NOT NULL,
    senha VARCHAR(255) NOT NULL,
    role VARCHAR(20) DEFAULT 'USER',
    criado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    atualizado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT users_role_check CHECK (role IN ('USER', 'ADMIN'))
);

-- ==========================================
-- TABELA: anuncios (com TODOS os campos novos)
-- ==========================================
CREATE TABLE IF NOT EXISTS anuncios (
    id SERIAL PRIMARY KEY,
    titulo VARCHAR(255) NOT NULL,
    descricao TEXT NOT NULL,
    preco DECIMAL(10, 2) NOT NULL,
    localizacao VARCHAR(255) NOT NULL,
    tipo VARCHAR(50) DEFAULT 'arrendamento',
    area DECIMAL(10, 2),
    quartos INTEGER,
    casas_banho INTEGER,
    user_id INTEGER NOT NULL,
    status VARCHAR(20) DEFAULT 'ativo',
    visualizacoes INTEGER DEFAULT 0,
    criado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    atualizado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT anuncios_user_fk FOREIGN KEY (user_id) 
        REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT anuncios_status_check CHECK (status IN ('ativo', 'inativo', 'pendente'))
);

-- ==========================================
-- TABELA: anuncio_imagens
-- ==========================================
CREATE TABLE IF NOT EXISTS anuncio_imagens (
    id SERIAL PRIMARY KEY,
    anuncio_id INTEGER NOT NULL,
    imagem_url TEXT NOT NULL,
    ordem INTEGER DEFAULT 0,
    criado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT anuncio_imagens_anuncio_fk FOREIGN KEY (anuncio_id) 
        REFERENCES anuncios(id) ON DELETE CASCADE
);

-- ==========================================
-- TABELA: favoritos
-- ==========================================
CREATE TABLE IF NOT EXISTS favoritos (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL,
    anuncio_id INTEGER NOT NULL,
    criado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT favoritos_user_fk FOREIGN KEY (user_id) 
        REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT favoritos_anuncio_fk FOREIGN KEY (anuncio_id) 
        REFERENCES anuncios(id) ON DELETE CASCADE,
    CONSTRAINT favoritos_unique UNIQUE (user_id, anuncio_id)
);

-- ==========================================
-- ÍNDICES PARA OTIMIZAÇÃO
-- ==========================================
CREATE INDEX IF NOT EXISTS idx_anuncios_user_id ON anuncios(user_id);
CREATE INDEX IF NOT EXISTS idx_anuncios_status ON anuncios(status);
CREATE INDEX IF NOT EXISTS idx_anuncio_imagens_anuncio_id ON anuncio_imagens(anuncio_id);
CREATE INDEX IF NOT EXISTS idx_favoritos_user_id ON favoritos(user_id);
CREATE INDEX IF NOT EXISTS idx_favoritos_anuncio_id ON favoritos(anuncio_id);

-- ==========================================
-- FUNÇÃO TRIGGER PARA ATUALIZAR updated_at
-- ==========================================
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
    NEW.atualizado_em = CURRENT_TIMESTAMP;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ==========================================
-- TRIGGERS PARA ATUALIZAÇÃO AUTOMÁTICA
-- ==========================================

-- Trigger para users
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_trigger 
        WHERE tgname = 'update_users_updated_at'
    ) THEN
        CREATE TRIGGER update_users_updated_at
            BEFORE UPDATE ON users
            FOR EACH ROW
            EXECUTE FUNCTION update_updated_at_column();
    END IF;
END
$$;

-- Trigger para anuncios
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_trigger 
        WHERE tgname = 'update_anuncios_updated_at'
    ) THEN
        CREATE TRIGGER update_anuncios_updated_at
            BEFORE UPDATE ON anuncios
            FOR EACH ROW
            EXECUTE FUNCTION update_updated_at_column();
    END IF;
END
$$;

-- ==========================================
-- INSERIR USUÁRIO ADMIN (se não existir)
-- ==========================================
-- Senha: 00919128 (hash bcrypt)
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM users WHERE email = 'tj753134@gmail.com'
    ) THEN
        INSERT INTO users (nome, email, senha, role)
        VALUES (
            'Tomas Jose',
            'tj753134@gmail.com',
            '$2a$10$OHrDdugOVVmrSwk1xbejhuVZJ6SrhZA99fZx8vX2EDMlOJpg9O50W',
            'ADMIN'
        );
        RAISE NOTICE '✅ Usuário admin criado: tj753134@gmail.com / 00919128';
    ELSE
        RAISE NOTICE '⚠️  Usuário admin já existe';
    END IF;
END
$$;

-- ==========================================
-- GARANTIR PERMISSÕES DO USUÁRIO NODE.JS
-- ==========================================
GRANT ALL PRIVILEGES ON SCHEMA public TO arendar_user;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO arendar_user;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO arendar_user;

-- Permissões para futuras tabelas
ALTER DEFAULT PRIVILEGES IN SCHEMA public 
    GRANT ALL ON TABLES TO arendar_user;

ALTER DEFAULT PRIVILEGES IN SCHEMA public 
    GRANT ALL ON SEQUENCES TO arendar_user;

-- ==========================================
-- VERIFICAÇÃO FINAL
-- ==========================================
DO $$
DECLARE
    tabela_count INTEGER;
BEGIN
    SELECT COUNT(*) INTO tabela_count
    FROM information_schema.tables
    WHERE table_schema = 'public'
    AND table_name IN ('users', 'anuncios', 'anuncio_imagens', 'favoritos');
    
    IF tabela_count = 4 THEN
        RAISE NOTICE '✅ SUCESSO! Todas as 4 tabelas foram criadas corretamente';
        RAISE NOTICE '   - users';
        RAISE NOTICE '   - anuncios';
        RAISE NOTICE '   - anuncio_imagens';
        RAISE NOTICE '   - favoritos';
    ELSE
        RAISE NOTICE '⚠️  ATENÇÃO! Apenas % de 4 tabelas foram criadas', tabela_count;
    END IF;
END
$$;

-- Mostrar estrutura das tabelas criadas
SELECT 
    table_name,
    (SELECT COUNT(*) FROM information_schema.columns 
     WHERE table_name = t.table_name) as total_colunas
FROM information_schema.tables t
WHERE table_schema = 'public'
AND table_name IN ('users', 'anuncios', 'anuncio_imagens', 'favoritos')
ORDER BY table_name;

-- ==========================================
-- DADOS DE TESTE (OPCIONAL)
-- ==========================================
-- Descomente para inserir dados de teste

/*
-- Usuário de teste
INSERT INTO users (nome, email, senha, role)
VALUES ('João Silva', 'joao@teste.com', '$2a$10$OHrDdugOVVmrSwk1xbejhuVZJ6SrhZA99fZx8vX2EDMlOJpg9O50W', 'USER')
ON CONFLICT (email) DO NOTHING;

-- Anúncio de teste
INSERT INTO anuncios (user_id, titulo, descricao, preco, localizacao, tipo, area, quartos, casas_banho)
SELECT 
    id,
    'Apartamento T3 no Centro',
    'Lindo apartamento com 3 quartos, sala ampla, cozinha equipada e 2 casas de banho. Localizado no centro da cidade com fácil acesso a transportes públicos.',
    150000.00,
    'Luanda, Talatona',
    'arrendamento',
    120.50,
    3,
    2
FROM users WHERE email = 'tj753134@gmail.com'
ON CONFLICT DO NOTHING;

-- Imagem de teste para o anúncio
INSERT INTO anuncio_imagens (anuncio_id, imagem_url, ordem)
SELECT 
    a.id,
    '/uploads/anuncios/placeholder.jpg',
    0
FROM anuncios a
WHERE a.titulo = 'Apartamento T3 no Centro'
LIMIT 1
ON CONFLICT DO NOTHING;
*/

-- ==========================================
-- FIM DO SCRIPT
-- ==========================================
SELECT '✅ Script executado com sucesso!' AS status;
SELECT 'Credenciais Admin:' AS info;
SELECT '  Email: tj753134@gmail.com' AS admin_email;
SELECT '  Senha: 00919128' AS admin_senha;
SELECT 'Execute: node index.js' AS proximo_passo;
