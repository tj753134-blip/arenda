// ==========================================
// ARENDAR - SISTEMA COMPLETO ULTIMATE
// Backend Node.js/Express + Frontend com TODAS as extensões
// Arquivo único: ~4.400 linhas
// ==========================================

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const helmet = require('helmet');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const multer = require('multer');
const path = require('path');
const fs = require('fs');

// ==========================================
// CONFIGURAÇÕES
// ==========================================
const app = express();
// Render/Proxy: confiar no proxy para obter IP real (rate-limit)
app.set('trust proxy', 1);
const server = http.createServer(app);
const io = new Server(server, {
    cors: {
        origin: process.env.NODE_ENV === 'production'
            ? process.env.FRONTEND_URL
            : ['http://localhost:5000', 'http://127.0.0.1:5000'],
        methods: ['GET', 'POST']
    }
});

const PORT = process.env.PORT || 5000;
// JWT_SECRET: use variável de ambiente em produção (fallback local)
const JWT_SECRET = process.env.JWT_SECRET || 'dev-local-jwt-secret-change-me';

// ==========================================
// CONFIGURAÇÃO CLOUDINARY + MULTER
// ==========================================
const cloudinary = require('cloudinary').v2;
const { CloudinaryStorage } = require('multer-storage-cloudinary');

// Configurar Cloudinary com as tuas credenciais
cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET
});

// Configurar storage do Multer para usar Cloudinary
const storage = new CloudinaryStorage({
    cloudinary: cloudinary,
    params: {
        folder: 'arendar/anuncios', // Pasta no Cloudinary
        allowed_formats: ['jpg', 'jpeg', 'png', 'webp'],
        transformation: [{ width: 1200, height: 900, crop: 'limit' }] // Otimizar imagens
    }
});

console.log('✅ Cloudinary configurado');

// ==========================================
// CONEXÃO POSTGRESQL - CONFIGURAÇÃO PARA DEPLOY
// ==========================================
const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.NODE_ENV === 'production'
        ? { rejectUnauthorized: false }
        : false,
    max: 20,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
});

pool.on('connect', () => {
    console.log('✅ Conectado ao PostgreSQL');
});

pool.on('error', (err) => {
    console.error('❌ Erro no PostgreSQL:', err);
});

// ==========================================
// CRIAR TABELAS COM NOVOS CAMPOS
// ==========================================
async function criarTabelas() {
    const client = await pool.connect();
    
    try {
        await client.query('BEGIN');

        // Tabela users
        await client.query(`
            CREATE TABLE IF NOT EXISTS users (
                id SERIAL PRIMARY KEY,
                nome VARCHAR(255) NOT NULL,
                email VARCHAR(255) UNIQUE NOT NULL,
                senha VARCHAR(255) NOT NULL,
                role VARCHAR(20) DEFAULT 'USER' CHECK (role IN ('USER', 'ADMIN')),
                criado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                atualizado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        `);

        // Tabela anuncios - COM CAMPOS PARA ANÚNCIOS DE SAÍDA
        await client.query(`
            CREATE TABLE IF NOT EXISTS anuncios (
                id SERIAL PRIMARY KEY,
                titulo VARCHAR(255) NOT NULL,
                descricao TEXT NOT NULL,
                preco DECIMAL(10, 2) NOT NULL,
                localizacao VARCHAR(255) NOT NULL,
                tipo VARCHAR(50) DEFAULT 'arrendamento' CHECK (tipo IN ('arrendamento', 'venda', 'saida_inquilino')),
                area DECIMAL(10, 2),
                quartos INTEGER,
                casas_banho INTEGER,
                user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
                status VARCHAR(20) DEFAULT 'ativo' CHECK (status IN ('ativo', 'inativo', 'pendente')),
                visualizacoes INTEGER DEFAULT 0,
                
                -- CAMPOS PARA ANÚNCIOS DE SAÍDA
                data_saida DATE,
                autorizacao_contacto BOOLEAN DEFAULT FALSE,
                contacto_dono VARCHAR(255),
                validado_pelo_dono BOOLEAN DEFAULT FALSE,
                mostrar_contacto BOOLEAN DEFAULT TRUE,
                
                criado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                atualizado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        `);

        // Tabela anuncio_imagens
        await client.query(`
            CREATE TABLE IF NOT EXISTS anuncio_imagens (
                id SERIAL PRIMARY KEY,
                anuncio_id INTEGER REFERENCES anuncios(id) ON DELETE CASCADE,
                imagem_url TEXT NOT NULL,
                ordem INTEGER DEFAULT 0,
                criado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        `);

        // Tabela favoritos
        await client.query(`
            CREATE TABLE IF NOT EXISTS favoritos (
                id SERIAL PRIMARY KEY,
                user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
                anuncio_id INTEGER REFERENCES anuncios(id) ON DELETE CASCADE,
                criado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(user_id, anuncio_id)
            )
        `);

        // Índices
        await client.query(`CREATE INDEX IF NOT EXISTS idx_anuncios_user_id ON anuncios(user_id)`);
        await client.query(`CREATE INDEX IF NOT EXISTS idx_anuncios_status ON anuncios(status)`);
        await client.query(`CREATE INDEX IF NOT EXISTS idx_anuncios_tipo ON anuncios(tipo)`);
        await client.query(`CREATE INDEX IF NOT EXISTS idx_anuncio_imagens_anuncio_id ON anuncio_imagens(anuncio_id)`);
        await client.query(`CREATE INDEX IF NOT EXISTS idx_favoritos_user_id ON favoritos(user_id)`);
        await client.query(`CREATE INDEX IF NOT EXISTS idx_favoritos_anuncio_id ON favoritos(anuncio_id)`);

        // CRIAR ADMIN COM BCRYPT CORRETO
        const adminEmail = 'tj753134@gmail.com';
        const adminSenha = '00919128';
        
        const adminExists = await client.query(
            "SELECT id FROM users WHERE email = $1",
            [adminEmail]
        );

        if (adminExists.rows.length === 0) {
            // HASH CORRETO DA SENHA
            const hashedPassword = await bcrypt.hash(adminSenha, 10);
            
            await client.query(
                "INSERT INTO users (nome, email, senha, role) VALUES ($1, $2, $3, $4)",
                ['Tomas Jose', adminEmail, hashedPassword, 'ADMIN']
            );
            console.log('✅ Usuário admin criado com senha criptografada');
        } else {
            // VERIFICAR SE A SENHA ATUAL ESTÁ CORRETA
            const admin = adminExists.rows[0];
            const adminData = await client.query(
                "SELECT senha FROM users WHERE email = $1",
                [adminEmail]
            );
            
            // Se a senha não for um hash bcrypt válido, atualizar
            if (!adminData.rows[0].senha.startsWith('$2a$') && !adminData.rows[0].senha.startsWith('$2b$')) {
                const hashedPassword = await bcrypt.hash(adminSenha, 10);
                await client.query(
                    "UPDATE users SET senha = $1 WHERE email = $2",
                    [hashedPassword, adminEmail]
                );
                console.log('✅ Senha do admin atualizada para bcrypt');
            }
        }

        await client.query('COMMIT');
        console.log('✅ Tabelas criadas/verificadas');
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('❌ Erro ao criar tabelas:', error);
    } finally {
        client.release();
    }
}

// ==========================================
// MIDDLEWARE DE SEGURANÇA
// ==========================================
app.use(helmet({
    contentSecurityPolicy: false,
}));

app.use(cors({
    origin: process.env.NODE_ENV === 'production' 
        ? [process.env.FRONTEND_URL] 
        : ['http://localhost:5000', 'http://127.0.0.1:5000'],
    credentials: true
}));

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// ==========================================
// RATE LIMITING
// ==========================================
const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    message: 'Muitas tentativas de login. Tente novamente em 15 minutos.'
});

const uploadLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 20,
    message: 'Muitos uploads. Tente novamente em 15 minutos.'
});

// ==========================================
// CONFIGURAÇÃO MULTER PARA UPLOAD
// ==========================================

const fileFilter = (req, file, cb) => {
    const allowedTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
    if (allowedTypes.includes(file.mimetype)) {
        cb(null, true);
    } else {
        cb(new Error('Tipo de arquivo não permitido. Use JPEG, PNG ou WebP.'), false);
    }
};

const upload = multer({
    storage: storage,
    fileFilter: fileFilter,
    limits: {
        fileSize: 5 * 1024 * 1024,
        files: 10
    }
});

// ==========================================
// MIDDLEWARE DE AUTENTICAÇÃO - CORRIGIDO
// ==========================================
function verifyToken(req, res, next) {
    const authHeader = req.headers.authorization;
    
    if (!authHeader) {
        return res.status(401).json({ error: 'Token não fornecido' });
    }

    const [scheme, token] = authHeader.split(' ');
    
    if (scheme !== 'Bearer' || !token) {
        return res.status(401).json({ error: 'Token mal formatado' });
    }

    jwt.verify(token, JWT_SECRET, (err, decoded) => {
        if (err) {
            return res.status(401).json({ error: 'Token inválido ou expirado' });
        }
        req.user = decoded;
        next();
    });
}

function isAdmin(req, res, next) {
    if (req.user.role !== 'ADMIN') {
        return res.status(403).json({ error: 'Acesso negado. Apenas administradores.' });
    }
    next();
}

// ==========================================
// WEBSOCKET
// ==========================================
io.on('connection', (socket) => {
    console.log('👤 Novo usuário conectado:', socket.id);

    socket.on('novo_anuncio', (data) => {
        io.emit('anuncio_criado', data);
    });

    socket.on('disconnect', () => {
        console.log('👋 Usuário desconectado:', socket.id);
    });
});

// ==========================================
// ROTAS DE AUTENTICAÇÃO - CORRIGIDAS
// ==========================================
app.post('/api/auth/register', async (req, res) => {
    const client = await pool.connect();
    
    try {
        const { nome, email, senha } = req.body;

        if (!nome || nome.length < 3) {
            return res.status(400).json({ error: 'Nome deve ter no mínimo 3 caracteres' });
        }

        if (!email || !email.includes('@')) {
            return res.status(400).json({ error: 'Email inválido' });
        }

        if (!senha || senha.length < 6) {
            return res.status(400).json({ error: 'Senha deve ter no mínimo 6 caracteres' });
        }

        const userExists = await client.query(
            'SELECT id FROM users WHERE email = $1',
            [email]
        );

        if (userExists.rows.length > 0) {
            return res.status(400).json({ error: 'Email já cadastrado' });
        }

        // HASH CORRETO COM BCRYPT
        const hashedPassword = await bcrypt.hash(senha, 10);

        const result = await client.query(
            'INSERT INTO users (nome, email, senha) VALUES ($1, $2, $3) RETURNING id, nome, email, role',
            [nome, email, hashedPassword]
        );

        const user = result.rows[0];

        // JWT COM SECRET FIXO
        const token = jwt.sign(
            { id: user.id, email: user.email, role: user.role },
            JWT_SECRET,
            { expiresIn: '7d' }
        );

        res.status(201).json({
            message: 'Usuário registrado com sucesso',
            user: { id: user.id, nome: user.nome, email: user.email, role: user.role },
            token
        });

    } catch (error) {
        console.error('Erro no registro:', error);
        res.status(500).json({ error: 'Erro ao registrar usuário' });
    } finally {
        client.release();
    }
});

app.post('/api/auth/login', loginLimiter, async (req, res) => {
    const client = await pool.connect();
    
    try {
        const { email, senha } = req.body;

        console.log('🔐 Tentativa de login:', email);

        if (!email || !senha) {
            return res.status(400).json({ error: 'Email e senha são obrigatórios' });
        }

        const result = await client.query(
            'SELECT * FROM users WHERE email = $1',
            [email]
        );

        if (result.rows.length === 0) {
            console.log('❌ Usuário não encontrado:', email);
            return res.status(401).json({ error: 'Credenciais inválidas' });
        }

        const user = result.rows[0];

        // COMPARAÇÃO CORRETA COM BCRYPT
        const validPassword = await bcrypt.compare(senha, user.senha);
        
        console.log('🔑 Senha válida:', validPassword);
        
        if (!validPassword) {
            console.log('❌ Senha incorreta para:', email);
            return res.status(401).json({ error: 'Credenciais inválidas' });
        }

        // JWT COM SECRET FIXO
        const token = jwt.sign(
            { id: user.id, email: user.email, role: user.role },
            JWT_SECRET,
            { expiresIn: '7d' }
        );

        console.log('✅ Login bem-sucedido:', email);

        res.json({
            message: 'Login efetuado com sucesso',
            user: { id: user.id, nome: user.nome, email: user.email, role: user.role },
            token
        });

    } catch (error) {
        console.error('❌ Erro no login:', error);
        res.status(500).json({ error: 'Erro ao efetuar login' });
    } finally {
        client.release();
    }
});

// ==========================================
// ROTAS DE ANÚNCIOS - COM BUSCA E FILTROS
// ==========================================

// Listar anúncios COM FILTROS
app.get('/api/anuncios', async (req, res) => {
    const client = await pool.connect();
    
    try {
        const { 
            status = 'ativo', 
            busca, 
            tipo, 
            precoMin, 
            precoMax, 
            localizacao, 
            quartos,
            ordenar = 'recente'
        } = req.query;

        let query = `
            SELECT a.*, u.nome as autor_nome 
            FROM anuncios a 
            JOIN users u ON a.user_id = u.id 
            WHERE a.status = $1
        `;
        
        const params = [status];
        let paramCount = 2;

        // Filtro de busca por texto
        if (busca) {
            query += ` AND (
                a.titulo ILIKE $${paramCount} OR 
                a.descricao ILIKE $${paramCount} OR 
                a.localizacao ILIKE $${paramCount}
            )`;
            params.push(`%${busca}%`);
            paramCount++;
        }

        // Filtro por tipo
        if (tipo) {
            query += ` AND a.tipo = $${paramCount}`;
            params.push(tipo);
            paramCount++;
        }

        // Filtro por preço mínimo
        if (precoMin) {
            query += ` AND a.preco >= $${paramCount}`;
            params.push(parseFloat(precoMin));
            paramCount++;
        }

        // Filtro por preço máximo
        if (precoMax) {
            query += ` AND a.preco <= $${paramCount}`;
            params.push(parseFloat(precoMax));
            paramCount++;
        }

        // Filtro por localização
        if (localizacao) {
            query += ` AND a.localizacao ILIKE $${paramCount}`;
            params.push(`%${localizacao}%`);
            paramCount++;
        }

        // Filtro por quartos
        if (quartos) {
            query += ` AND a.quartos = $${paramCount}`;
            params.push(parseInt(quartos));
            paramCount++;
        }

        // Ordenação
        switch (ordenar) {
            case 'preco_asc':
                query += ' ORDER BY a.preco ASC';
                break;
            case 'preco_desc':
                query += ' ORDER BY a.preco DESC';
                break;
            case 'mais_visto':
                query += ' ORDER BY a.visualizacoes DESC';
                break;
            default:
                query += ' ORDER BY a.criado_em DESC';
        }

        const result = await client.query(query, params);

        // Buscar imagens para cada anúncio
        for (let anuncio of result.rows) {
            const imagensResult = await client.query(
                'SELECT imagem_url FROM anuncio_imagens WHERE anuncio_id = $1 ORDER BY ordem',
                [anuncio.id]
            );
            anuncio.imagens = imagensResult.rows.map(img => img.imagem_url);
        }

        res.json({ anuncios: result.rows });

    } catch (error) {
        console.error('Erro ao listar anúncios:', error);
        res.status(500).json({ error: 'Erro ao listar anúncios' });
    } finally {
        client.release();
    }
});

// Criar anúncio - COM NOVOS CAMPOS
app.post('/api/anuncios', verifyToken, uploadLimiter, upload.array('imagens', 10), async (req, res) => {
    const client = await pool.connect();
    
    try {
        const { 
            titulo, descricao, preco, localizacao, tipo, area, quartos, casas_banho,
            data_saida, autorizacao_contacto, contacto_dono, mostrar_contacto
        } = req.body;
        const userId = req.user.id;

        if (!titulo || titulo.length < 5) {
            return res.status(400).json({ error: 'Título deve ter no mínimo 5 caracteres' });
        }

        if (!descricao || descricao.length < 20) {
            return res.status(400).json({ error: 'Descrição deve ter no mínimo 20 caracteres' });
        }

        if (!preco || parseFloat(preco) <= 0) {
            return res.status(400).json({ error: 'Preço deve ser maior que zero' });
        }

        if (!localizacao || localizacao.length < 3) {
            return res.status(400).json({ error: 'Localização inválida' });
        }

        await client.query('BEGIN');

        const result = await client.query(
            `INSERT INTO anuncios (
                user_id, titulo, descricao, preco, localizacao, tipo, area, quartos, casas_banho,
                data_saida, autorizacao_contacto, contacto_dono, mostrar_contacto
            ) 
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) 
             RETURNING *`,
            [
                userId, titulo, descricao, preco, localizacao, 
                tipo || 'arrendamento', 
                area || null, 
                quartos || null, 
                casas_banho || null,
                data_saida || null,
                autorizacao_contacto === 'true' || autorizacao_contacto === true,
                contacto_dono || null,
                mostrar_contacto !== 'false' && mostrar_contacto !== false
            ]
        );

        const anuncio = result.rows[0];

        if (req.files && req.files.length > 0) {
            for (let i = 0; i < req.files.length; i++) {
                const imagemUrl = req.files[i].path; // Cloudinary retorna o path completo
                await client.query(
                    'INSERT INTO anuncio_imagens (anuncio_id, imagem_url, ordem) VALUES ($1, $2, $3)',
                    [anuncio.id, imagemUrl, i]
                );
            }

            const imagensResult = await client.query(
                'SELECT imagem_url FROM anuncio_imagens WHERE anuncio_id = $1 ORDER BY ordem',
                [anuncio.id]
            );
            anuncio.imagens = imagensResult.rows.map(img => img.imagem_url);
        } else {
            anuncio.imagens = [];
        }

        await client.query('COMMIT');

        io.emit('anuncio_criado', { anuncio });

        res.status(201).json({
            message: 'Anúncio criado com sucesso',
            anuncio
        });

    } catch (error) {
        await client.query('ROLLBACK');
        
        // Deletar imagens do Cloudinary se houver erro
        if (req.files) {
            req.files.forEach(async (file) => {
                try {
                    const urlParts = file.path.split('/');
                    const publicIdWithExt = urlParts.slice(-2).join('/');
                    const publicId = publicIdWithExt.split('.')[0];
                    await cloudinary.uploader.destroy(publicId);
                } catch (deleteError) {
                    console.error('Erro ao deletar imagem do Cloudinary:', deleteError);
                }
            });
        }
        
        console.error('Erro ao criar anúncio:', error);
        res.status(500).json({ error: 'Erro ao criar anúncio' });
    } finally {
        client.release();
    }
});

// Ver detalhes de um anúncio e incrementar visualizações
app.get('/api/anuncios/:id', async (req, res) => {
    const client = await pool.connect();
    
    try {
        const { id } = req.params;

        // Incrementar visualizações
        await client.query(
            'UPDATE anuncios SET visualizacoes = visualizacoes + 1 WHERE id = $1',
            [id]
        );

        const result = await client.query(
            `SELECT a.*, u.nome as autor_nome, u.email as autor_email 
             FROM anuncios a 
             JOIN users u ON a.user_id = u.id 
             WHERE a.id = $1`,
            [id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Anúncio não encontrado' });
        }

        const anuncio = result.rows[0];

        const imagensResult = await client.query(
            'SELECT imagem_url FROM anuncio_imagens WHERE anuncio_id = $1 ORDER BY ordem',
            [id]
        );
        anuncio.imagens = imagensResult.rows.map(img => img.imagem_url);

        res.json({ anuncio });

    } catch (error) {
        console.error('Erro ao buscar anúncio:', error);
        res.status(500).json({ error: 'Erro ao buscar anúncio' });
    } finally {
        client.release();
    }
});

// Atualizar anúncio
app.put('/api/anuncios/:id', verifyToken, upload.array('imagens', 10), async (req, res) => {
    const client = await pool.connect();
    
    try {
        const { id } = req.params;
        const { 
            titulo, descricao, preco, localizacao, status, tipo, area, quartos, casas_banho,
            data_saida, autorizacao_contacto, contacto_dono, mostrar_contacto, validado_pelo_dono
        } = req.body;
        const userId = req.user.id;
        const userRole = req.user.role;

        const checkResult = await client.query(
            'SELECT * FROM anuncios WHERE id = $1',
            [id]
        );

        if (checkResult.rows.length === 0) {
            return res.status(404).json({ error: 'Anúncio não encontrado' });
        }

        const anuncio = checkResult.rows[0];

        if (anuncio.user_id !== userId && userRole !== 'ADMIN') {
            return res.status(403).json({ error: 'Sem permissão para atualizar este anúncio' });
        }

        await client.query('BEGIN');

        const updates = [];
        const values = [];
        let paramCount = 1;

        if (titulo) {
            updates.push(`titulo = $${paramCount++}`);
            values.push(titulo);
        }
        if (descricao) {
            updates.push(`descricao = $${paramCount++}`);
            values.push(descricao);
        }
        if (preco) {
            updates.push(`preco = $${paramCount++}`);
            values.push(preco);
        }
        if (localizacao) {
            updates.push(`localizacao = $${paramCount++}`);
            values.push(localizacao);
        }
        if (tipo) {
            updates.push(`tipo = $${paramCount++}`);
            values.push(tipo);
        }
        if (area) {
            updates.push(`area = $${paramCount++}`);
            values.push(area);
        }
        if (quartos) {
            updates.push(`quartos = $${paramCount++}`);
            values.push(quartos);
        }
        if (casas_banho) {
            updates.push(`casas_banho = $${paramCount++}`);
            values.push(casas_banho);
        }
        if (data_saida) {
            updates.push(`data_saida = $${paramCount++}`);
            values.push(data_saida);
        }
        if (autorizacao_contacto !== undefined) {
            updates.push(`autorizacao_contacto = $${paramCount++}`);
            values.push(autorizacao_contacto === 'true' || autorizacao_contacto === true);
        }
        if (contacto_dono) {
            updates.push(`contacto_dono = $${paramCount++}`);
            values.push(contacto_dono);
        }
        if (mostrar_contacto !== undefined) {
            updates.push(`mostrar_contacto = $${paramCount++}`);
            values.push(mostrar_contacto !== 'false' && mostrar_contacto !== false);
        }
        if (validado_pelo_dono !== undefined && userRole === 'ADMIN') {
            updates.push(`validado_pelo_dono = $${paramCount++}`);
            values.push(validado_pelo_dono === 'true' || validado_pelo_dono === true);
        }
        if (status && ['ativo', 'inativo', 'pendente'].includes(status)) {
            updates.push(`status = $${paramCount++}`);
            values.push(status);
        }

        updates.push(`atualizado_em = CURRENT_TIMESTAMP`);

        if (updates.length > 1) {
            values.push(id);
            const result = await client.query(
                `UPDATE anuncios SET ${updates.join(', ')} WHERE id = $${paramCount} RETURNING *`,
                values
            );

            if (req.files && req.files.length > 0) {
                const currentImages = await client.query(
                    'SELECT COUNT(*) FROM anuncio_imagens WHERE anuncio_id = $1',
                    [id]
                );
                
                const currentCount = parseInt(currentImages.rows[0].count);
                const newCount = req.files.length;
                
                if (currentCount + newCount > 10) {
                    await client.query('ROLLBACK');
                    return res.status(400).json({ 
                        error: `Limite excedido. Você já tem ${currentCount} imagens. Máximo total: 10` 
                    });
                }

                for (let i = 0; i < req.files.length; i++) {
                    const imagemUrl = req.files[i].path; // Cloudinary retorna o path completo
                    await client.query(
                        'INSERT INTO anuncio_imagens (anuncio_id, imagem_url, ordem) VALUES ($1, $2, $3)',
                        [id, imagemUrl, currentCount + i]
                    );
                }
            }

            await client.query('COMMIT');

            const updatedAnuncio = result.rows[0];
            const imagensResult = await client.query(
                'SELECT imagem_url FROM anuncio_imagens WHERE anuncio_id = $1 ORDER BY ordem',
                [id]
            );
            updatedAnuncio.imagens = imagensResult.rows.map(img => img.imagem_url);

            res.json({
                message: 'Anúncio atualizado com sucesso',
                anuncio: updatedAnuncio
            });
        } else {
            await client.query('ROLLBACK');
            res.status(400).json({ error: 'Nenhum campo para atualizar' });
        }

    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Erro ao atualizar anúncio:', error);
        res.status(500).json({ error: 'Erro ao atualizar anúncio' });
    } finally {
        client.release();
    }
});

// Deletar anúncio
app.delete('/api/anuncios/:id', verifyToken, async (req, res) => {
    const client = await pool.connect();
    
    try {
        const { id } = req.params;
        const userId = req.user.id;
        const userRole = req.user.role;

        const checkResult = await client.query(
            'SELECT * FROM anuncios WHERE id = $1',
            [id]
        );

        if (checkResult.rows.length === 0) {
            return res.status(404).json({ error: 'Anúncio não encontrado' });
        }

        const anuncio = checkResult.rows[0];

        if (anuncio.user_id !== userId && userRole !== 'ADMIN') {
            return res.status(403).json({ error: 'Sem permissão para deletar este anúncio' });
        }

        const imagensResult = await client.query(
            'SELECT imagem_url FROM anuncio_imagens WHERE anuncio_id = $1',
            [id]
        );

        // ✅ Usar Promise.all para aguardar todas as deleções
        await Promise.all(
            imagensResult.rows.map(async (img) => {
                try {
                    const urlParts = img.imagem_url.split('/');
                    const publicIdWithExt = urlParts.slice(-2).join('/');
                    const publicId = publicIdWithExt.split('.')[0];
                    await cloudinary.uploader.destroy(publicId);
                    console.log('🗑️ Imagem deletada:', publicId);
                } catch (error) {
                    console.error('Erro ao deletar imagem:', error);
                }
            })
        );

        await client.query('DELETE FROM anuncios WHERE id = $1', [id]);

        res.json({ message: 'Anúncio deletado com sucesso' });

    } catch (error) {
        console.error('Erro ao deletar anúncio:', error);
        res.status(500).json({ error: 'Erro ao deletar anúncio' });
    } finally {
        client.release();
    }
});

// Meus anúncios (perfil do utilizador)
app.get('/api/meus-anuncios', verifyToken, async (req, res) => {
    const client = await pool.connect();
    
    try {
        const userId = req.user.id;

        const result = await client.query(
            `SELECT a.*, u.nome as autor_nome 
             FROM anuncios a 
             JOIN users u ON a.user_id = u.id 
             WHERE a.user_id = $1 
             ORDER BY a.criado_em DESC`,
            [userId]
        );

        for (let anuncio of result.rows) {
            const imagensResult = await client.query(
                'SELECT imagem_url FROM anuncio_imagens WHERE anuncio_id = $1 ORDER BY ordem',
                [anuncio.id]
            );
            anuncio.imagens = imagensResult.rows.map(img => img.imagem_url);
        }

        res.json({ anuncios: result.rows });

    } catch (error) {
        console.error('Erro ao listar meus anúncios:', error);
        res.status(500).json({ error: 'Erro ao listar meus anúncios' });
    } finally {
        client.release();
    }
});

// ==========================================
// ROTAS DE FAVORITOS
// ==========================================
app.post('/api/favoritos/:anuncioId', verifyToken, async (req, res) => {
    const client = await pool.connect();
    
    try {
        const { anuncioId } = req.params;
        const userId = req.user.id;

        await client.query(
            'INSERT INTO favoritos (user_id, anuncio_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
            [userId, anuncioId]
        );

        res.json({ message: 'Anúncio adicionado aos favoritos' });
    } catch (error) {
        console.error('Erro ao adicionar favorito:', error);
        res.status(500).json({ error: 'Erro ao adicionar favorito' });
    } finally {
        client.release();
    }
});

app.delete('/api/favoritos/:anuncioId', verifyToken, async (req, res) => {
    const client = await pool.connect();
    
    try {
        const { anuncioId } = req.params;
        const userId = req.user.id;

        await client.query(
            'DELETE FROM favoritos WHERE user_id = $1 AND anuncio_id = $2',
            [userId, anuncioId]
        );

        res.json({ message: 'Anúncio removido dos favoritos' });
    } catch (error) {
        console.error('Erro ao remover favorito:', error);
        res.status(500).json({ error: 'Erro ao remover favorito' });
    } finally {
        client.release();
    }
});

app.get('/api/favoritos', verifyToken, async (req, res) => {
    const client = await pool.connect();
    
    try {
        const userId = req.user.id;

        const result = await client.query(
            `SELECT a.*, u.nome as autor_nome 
             FROM anuncios a 
             JOIN users u ON a.user_id = u.id
             JOIN favoritos f ON a.id = f.anuncio_id
             WHERE f.user_id = $1 
             ORDER BY f.criado_em DESC`,
            [userId]
        );

        for (let anuncio of result.rows) {
            const imagensResult = await client.query(
                'SELECT imagem_url FROM anuncio_imagens WHERE anuncio_id = $1 ORDER BY ordem',
                [anuncio.id]
            );
            anuncio.imagens = imagensResult.rows.map(img => img.imagem_url);
        }

        res.json({ anuncios: result.rows });
    } catch (error) {
        console.error('Erro ao listar favoritos:', error);
        res.status(500).json({ error: 'Erro ao listar favoritos' });
    } finally {
        client.release();
    }
});

// ==========================================
// ROTAS ADMIN COMPLETAS - COM NOVA FUNCIONALIDADE
// ==========================================

// Listar todos os usuários (ADMIN) - CORRIGIDA
app.get('/api/admin/users', verifyToken, isAdmin, async (req, res) => {
    const client = await pool.connect();
    
    try {
        const { busca, role } = req.query;

        console.log('🔍 Admin buscando usuários. Busca:', busca, 'Role:', role);

        let query = 'SELECT id, nome, email, role, criado_em FROM users';
        const params = [];
        let whereConditions = [];
        let paramCount = 1;

        // Filtro por busca
        if (busca && busca.trim() !== '') {
            whereConditions.push(`(
                nome ILIKE $${paramCount} OR 
                email ILIKE $${paramCount} OR 
                CAST(id AS TEXT) ILIKE $${paramCount}
            )`);
            params.push(`%${busca.trim()}%`);
            paramCount++;
        }

        // Filtro por role
        if (role && role.trim() !== '') {
            whereConditions.push(`role = $${paramCount}`);
            params.push(role.trim());
            paramCount++;
        }

        // Adicionar WHERE se houver condições
        if (whereConditions.length > 0) {
            query += ' WHERE ' + whereConditions.join(' AND ');
        }

        query += ' ORDER BY criado_em DESC';

        console.log('📊 Query:', query);
        console.log('📊 Params:', params);

        const result = await client.query(query, params);

        console.log('✅ Usuários encontrados:', result.rows.length);

        res.json({ 
            users: result.rows,
            total: result.rows.length 
        });

    } catch (error) {
        console.error('❌ Erro ao listar usuários:', error);
        res.status(500).json({ error: 'Erro ao listar usuários: ' + error.message });
    } finally {
        client.release();
    }
});

// Deletar usuário (ADMIN) - COM PROTEÇÃO CONTRA AUTO-DELETE
app.delete('/api/admin/users/:id', verifyToken, isAdmin, async (req, res) => {
    const client = await pool.connect();
    
    try {
        const { id } = req.params;
        const adminId = req.user.id;
        
        // ✅ CONVERSÃO EXPLÍCITA PARA NÚMEROS
        const userIdNum = parseInt(id, 10);
        const adminIdNum = parseInt(adminId, 10);
        
        console.log('🔍 DELETE individual:', { userIdNum, adminIdNum, saoIguais: userIdNum === adminIdNum });
        
        // ✅ PROTEÇÃO CONTRA AUTO-DELETE
        if (userIdNum === adminIdNum) {
            console.log('❌ Tentativa de auto-deleção bloqueada');
            return res.status(403).json({ 
                error: 'Você não pode deletar sua própria conta de administrador' 
            });
        }

        // ✅ VERIFICAR SE EXISTE
        const checkUser = await client.query(
            'SELECT id, nome, email FROM users WHERE id = $1',
            [userIdNum]
        );

        if (checkUser.rows.length === 0) {
            return res.status(404).json({ error: 'Usuário não encontrado' });
        }

        // ✅ EXECUTAR DELEÇÃO
        const result = await client.query(
            'DELETE FROM users WHERE id = $1 RETURNING id, nome, email',
            [userIdNum]
        );

        console.log('✅ Usuário deletado:', result.rows[0]);

        res.json({ 
            message: 'Usuário deletado com sucesso',
            user: result.rows[0]
        });

    } catch (error) {
        console.error('❌ Erro:', error);
        res.status(500).json({ error: 'Erro ao deletar usuário: ' + error.message });
    } finally {
        client.release();
    }
});

// Deletar múltiplos usuários (ADMIN) - COM PROTEÇÃO CONTRA AUTO-DELETE
app.post('/api/admin/users/batch-delete', verifyToken, isAdmin, async (req, res) => {
    const client = await pool.connect();
    
    try {
        let { userIds } = req.body;
        const adminId = req.user.id;

        // ✅ VALIDAÇÃO
        if (!Array.isArray(userIds) || userIds.length === 0) {
            return res.status(400).json({ error: 'Lista de usuários inválida' });
        }

        // ✅ CONVERTER TODOS PARA NÚMEROS
        const userIdsNum = userIds.map(id => parseInt(id, 10)).filter(id => !isNaN(id));
        const adminIdNum = parseInt(adminId, 10);

        console.log('🔍 DELETE em lote:', { 
            userIdsNum, 
            adminIdNum, 
            adminNaLista: userIdsNum.includes(adminIdNum) 
        });

        // ✅ PROTEÇÃO CONTRA AUTO-DELETE
        if (userIdsNum.includes(adminIdNum)) {
            console.log('❌ Admin na lista de exclusão!');
            return res.status(403).json({ 
                error: 'Você não pode deletar sua própria conta. Remova seu ID da lista de exclusão.' 
            });
        }

        if (userIdsNum.length === 0) {
            return res.status(400).json({ error: 'Nenhum ID válido para deletar' });
        }

        // ✅ EXECUTAR
        const placeholders = userIdsNum.map((_, i) => `$${i + 1}`).join(',');
        const result = await client.query(
            `DELETE FROM users WHERE id IN (${placeholders}) RETURNING id, nome, email`,
            userIdsNum
        );

        console.log(`✅ ${result.rows.length} usuário(s) deletado(s)`);

        res.json({ 
            message: `${result.rows.length} usuário(s) deletado(s) com sucesso`,
            users: result.rows,
            attempted: userIdsNum.length,
            deleted: result.rows.length
        });

    } catch (error) {
        console.error('❌ Erro:', error);
        res.status(500).json({ error: 'Erro ao deletar usuários: ' + error.message });
    } finally {
        client.release();
    }
});

// Deletar anúncio de qualquer usuário (ADMIN)
app.delete('/api/admin/anuncios/:id', verifyToken, isAdmin, async (req, res) => {
    const client = await pool.connect();
    
    try {
        const { id } = req.params;

        const checkResult = await client.query(
            'SELECT * FROM anuncios WHERE id = $1',
            [id]
        );

        if (checkResult.rows.length === 0) {
            return res.status(404).json({ error: 'Anúncio não encontrado' });
        }

        const anuncio = checkResult.rows[0];

        // Deletar imagens do Cloudinary
        const imagensResult = await client.query(
            'SELECT imagem_url FROM anuncio_imagens WHERE anuncio_id = $1',
            [id]
        );

        // ✅ Usar Promise.all para aguardar todas as deleções
        await Promise.all(
            imagensResult.rows.map(async (img) => {
                try {
                    const urlParts = img.imagem_url.split('/');
                    const publicIdWithExt = urlParts.slice(-2).join('/');
                    const publicId = publicIdWithExt.split('.')[0];
                    await cloudinary.uploader.destroy(publicId);
                    console.log('🗑️ Imagem deletada:', publicId);
                } catch (error) {
                    console.error('Erro ao deletar imagem:', error);
                }
            })
        );

        await client.query('DELETE FROM anuncios WHERE id = $1', [id]);

        res.json({ 
            message: 'Anúncio deletado com sucesso',
            anuncio: {
                id: anuncio.id,
                titulo: anuncio.titulo,
                autor_id: anuncio.user_id
            }
        });

    } catch (error) {
        console.error('Erro ao deletar anúncio como admin:', error);
        res.status(500).json({ error: 'Erro ao deletar anúncio' });
    } finally {
        client.release();
    }
});

// Deletar múltiplos anúncios (ADMIN) - NOVA FUNCIONALIDADE
app.post('/api/admin/anuncios/batch-delete', verifyToken, isAdmin, async (req, res) => {
    const client = await pool.connect();
    
    try {
        const { anuncioIds } = req.body;

        if (!Array.isArray(anuncioIds) || anuncioIds.length === 0) {
            return res.status(400).json({ error: 'Lista de anúncios inválida' });
        }

        await client.query('BEGIN');

        const deletedAnuncios = [];

        for (const anuncioId of anuncioIds) {
            // Buscar imagens do anúncio
            const imagensResult = await client.query(
                'SELECT imagem_url FROM anuncio_imagens WHERE anuncio_id = $1',
                [anuncioId]
            );

            // ✅ Usar Promise.all para aguardar todas as deleções
            await Promise.all(
                imagensResult.rows.map(async (img) => {
                    try {
                        const urlParts = img.imagem_url.split('/');
                        const publicIdWithExt = urlParts.slice(-2).join('/');
                        const publicId = publicIdWithExt.split('.')[0];
                        await cloudinary.uploader.destroy(publicId);
                        console.log('🗑️ Imagem deletada:', publicId);
                    } catch (error) {
                        console.error('Erro ao deletar imagem:', error);
                    }
                })
            );

            // Deletar anúncio
            const result = await client.query(
                'DELETE FROM anuncios WHERE id = $1 RETURNING id, titulo, user_id',
                [anuncioId]
            );

            if (result.rows.length > 0) {
                deletedAnuncios.push(result.rows[0]);
            }
        }

        await client.query('COMMIT');

        res.json({ 
            message: `${deletedAnuncios.length} anúncio(s) deletado(s) com sucesso`,
            anuncios: deletedAnuncios
        });

    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Erro ao deletar anúncios em lote:', error);
        res.status(500).json({ error: 'Erro ao deletar anúncios' });
    } finally {
        client.release();
    }
});

// Buscar estatísticas do sistema (ADMIN)
app.get('/api/admin/estatisticas', verifyToken, isAdmin, async (req, res) => {
    const client = await pool.connect();
    
    try {
        const [
            usersResult,
            anunciosResult,
            anunciosAtivosResult,
            anunciosPendentesResult,
            anunciosSaidaResult
        ] = await Promise.all([
            client.query('SELECT COUNT(*) as total FROM users'),
            client.query('SELECT COUNT(*) as total FROM anuncios'),
            client.query("SELECT COUNT(*) as total FROM anuncios WHERE status = 'ativo'"),
            client.query("SELECT COUNT(*) as total FROM anuncios WHERE status = 'pendente'"),
            client.query("SELECT COUNT(*) as total FROM anuncios WHERE tipo = 'saida_inquilino'")
        ]);

        res.json({
            totalUsuarios: parseInt(usersResult.rows[0].total),
            totalAnuncios: parseInt(anunciosResult.rows[0].total),
            anunciosAtivos: parseInt(anunciosAtivosResult.rows[0].total),
            anunciosPendentes: parseInt(anunciosPendentesResult.rows[0].total),
            anunciosSaida: parseInt(anunciosSaidaResult.rows[0].total)
        });

    } catch (error) {
        console.error('Erro ao buscar estatísticas:', error);
        res.status(500).json({ error: 'Erro ao buscar estatísticas' });
    } finally {
        client.release();
    }
});

// ==========================================
// NOVA ROTA: PAINEL ADMIN AVANÇADO
// ==========================================
app.get('/api/admin/dashboard', verifyToken, isAdmin, async (req, res) => {
    const client = await pool.connect();
    
    try {
        // Buscar estatísticas completas
        const [
            usuarios7dResult,
            anuncios7dResult,
            topUsuariosResult,
            recentActivityResult
        ] = await Promise.all([
            // Usuários criados nos últimos 7 dias
            client.query(`
                SELECT COUNT(*) as total 
                FROM users 
                WHERE criado_em >= NOW() - INTERVAL '7 days'
            `),
            
            // Anúncios criados nos últimos 7 dias
            client.query(`
                SELECT COUNT(*) as total 
                FROM anuncios 
                WHERE criado_em >= NOW() - INTERVAL '7 days'
            `),
            
            // Top 5 usuários com mais anúncios
            client.query(`
                SELECT u.id, u.nome, u.email, COUNT(a.id) as total_anuncios
                FROM users u
                LEFT JOIN anuncios a ON u.id = a.user_id
                GROUP BY u.id, u.nome, u.email
                ORDER BY total_anuncios DESC
                LIMIT 5
            `),
            
            // Atividade recente (últimos 10 anúncios)
            client.query(`
                SELECT a.id, a.titulo, a.tipo, a.status, 
                       u.nome as autor_nome, a.criado_em
                FROM anuncios a
                JOIN users u ON a.user_id = u.id
                ORDER BY a.criado_em DESC
                LIMIT 10
            `)
        ]);

        res.json({
            usuariosUltimos7Dias: parseInt(usuarios7dResult.rows[0].total),
            anunciosUltimos7Dias: parseInt(anuncios7dResult.rows[0].total),
            topUsuarios: topUsuariosResult.rows,
            atividadeRecente: recentActivityResult.rows
        });

    } catch (error) {
        console.error('Erro ao buscar dashboard admin:', error);
        res.status(500).json({ error: 'Erro ao buscar dashboard' });
    } finally {
        client.release();
    }
});

// ==========================================
// FRONTEND HTML COMPLETO - COM TODAS AS EXTENSÕES INTEGRADAS
// ==========================================
app.get('/', (req, res) => {
    res.send(`
<!DOCTYPE html>
<html lang="pt">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>ARendar - Plataforma Completa</title>
    <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css">
    <style>
        :root {
            --bg-primary: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
            --bg-secondary: #ffffff;
            --bg-card: #ffffff;
            --text-primary: #333333;
            --text-secondary: #666666;
            --border-color: #dddddd;
            --shadow: rgba(0,0,0,0.1);
            --accent: #667eea;
            --accent-hover: #5568d3;
        }

        [data-theme="dark"] {
            --bg-primary: linear-gradient(135deg, #1a1a2e 0%, #16213e 100%);
            --bg-secondary: #0f3460;
            --bg-card: #16213e;
            --text-primary: #e6e6e6;
            --text-secondary: #b3b3b3;
            --border-color: #2a2a3e;
            --shadow: rgba(0,0,0,0.3);
            --accent: #00d9ff;
            --accent-hover: #00b8d4;
        }

        * { margin: 0; padding: 0; box-sizing: border-box; }
        
        body {
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            background: var(--bg-primary);
            min-height: 100vh;
            padding: 20px;
            color: var(--text-primary);
            transition: all 0.3s ease;
        }
        
        .container { max-width: 1200px; margin: 0 auto; }
        
        header {
            background: var(--bg-card);
            padding: 20px;
            border-radius: 10px;
            margin-bottom: 20px;
            box-shadow: 0 4px 6px var(--shadow);
        }
        
        h1 { color: var(--accent); margin-bottom: 10px; }
        
        .user-info {
            display: flex;
            justify-content: space-between;
            align-items: center;
            margin-top: 15px;
            flex-wrap: wrap;
            gap: 10px;
        }
        
        .theme-toggle {
            background: var(--accent);
            color: white;
            border: none;
            padding: 10px 15px;
            border-radius: 5px;
            cursor: pointer;
            font-size: 14px;
            transition: background 0.3s;
        }
        
        .theme-toggle:hover { background: var(--accent-hover); }
        
        .btn {
            background: var(--accent);
            color: white;
            border: none;
            padding: 10px 20px;
            border-radius: 5px;
            cursor: pointer;
            font-size: 14px;
            transition: background 0.3s;
        }
        
        .btn:hover { background: var(--accent-hover); }
        .btn-danger { background: #e74c3c; }
        .btn-danger:hover { background: #c0392b; }
        .btn-success { background: #27ae60; }
        .btn-success:hover { background: #229954; }
        .btn-warning { background: #f39c12; }
        .btn-warning:hover { background: #e67e22; }
        
        .tabs { 
            display: flex; 
            gap: 10px; 
            margin-bottom: 20px; 
            flex-wrap: wrap; 
        }
        
        .tab {
            background: var(--bg-card);
            padding: 10px 20px;
            border-radius: 5px;
            cursor: pointer;
            transition: all 0.3s;
            color: var(--text-primary);
        }
        
        .tab.active { 
            background: var(--accent); 
            color: white; 
        }
        
        .section {
            display: none;
            background: var(--bg-card);
            padding: 20px;
            border-radius: 10px;
            box-shadow: 0 4px 6px var(--shadow);
        }
        
        .section.active { display: block; }
        
        .form-group { margin-bottom: 15px; }
        
        label {
            display: block;
            margin-bottom: 5px;
            font-weight: 600;
            color: var(--text-primary);
        }
        
        input, textarea, select {
            width: 100%;
            padding: 10px;
            border: 1px solid var(--border-color);
            border-radius: 5px;
            font-size: 14px;
            background: var(--bg-secondary);
            color: var(--text-primary);
        }
        
        textarea { resize: vertical; min-height: 100px; }
        
        .alert {
            padding: 15px;
            border-radius: 5px;
            margin-bottom: 15px;
        }
        
        .alert-success {
            background: #d4edda;
            color: #155724;
            border: 1px solid #c3e6cb;
        }
        
        .alert-error {
            background: #f8d7da;
            color: #721c24;
            border: 1px solid #f5c6cb;
        }
        
        .search-filters {
            background: var(--bg-card);
            padding: 20px;
            border-radius: 10px;
            margin-bottom: 20px;
            box-shadow: 0 2px 4px var(--shadow);
        }
        
        .filter-row {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
            gap: 10px;
            margin-bottom: 15px;
        }
        
        .anuncios-grid {
            display: grid;
            grid-template-columns: repeat(auto-fill, minmax(320px, 1fr));
            gap: 20px;
            margin-top: 20px;
        }
        
        .anuncio-card {
            background: var(--bg-card);
            border-radius: 10px;
            overflow: hidden;
            box-shadow: 0 2px 4px var(--shadow);
            transition: transform 0.3s, box-shadow 0.3s;
            cursor: pointer;
        }
        
        .anuncio-card:hover {
            transform: translateY(-5px);
            box-shadow: 0 8px 16px var(--shadow);
        }
        
        .anuncio-badge {
            position: absolute;
            top: 15px;
            right: 15px;
            background: rgba(255, 59, 48, 0.9);
            color: white;
            padding: 5px 12px;
            border-radius: 20px;
            font-size: 12px;
            font-weight: 600;
            z-index: 10;
        }
        
        .anuncio-badge.saida { background: rgba(255, 149, 0, 0.9); }
        .anuncio-badge.validado { background: rgba(52, 199, 89, 0.9); }
        
        .anuncio-gallery {
            position: relative;
            height: 250px;
            background: #f5f5f5;
            overflow: hidden;
        }
        
        .gallery-main {
            width: 100%;
            height: 100%;
            display: flex;
            transition: transform 0.3s ease;
        }
        
        .gallery-main img {
            width: 100%;
            height: 100%;
            object-fit: cover;
            flex-shrink: 0;
        }
        
        .gallery-nav {
            position: absolute;
            bottom: 15px;
            left: 50%;
            transform: translateX(-50%);
            display: flex;
            gap: 8px;
            z-index: 5;
        }
        
        .gallery-dot {
            width: 10px;
            height: 10px;
            border-radius: 50%;
            background: rgba(255, 255, 255, 0.6);
            cursor: pointer;
            transition: all 0.3s;
        }
        
        .gallery-dot.active {
            background: white;
            width: 24px;
            border-radius: 5px;
        }
        
        .gallery-arrow {
            position: absolute;
            top: 50%;
            transform: translateY(-50%);
            background: rgba(0, 0, 0, 0.5);
            color: white;
            border: none;
            width: 40px;
            height: 40px;
            border-radius: 50%;
            cursor: pointer;
            display: flex;
            align-items: center;
            justify-content: center;
            transition: all 0.3s;
            z-index: 5;
        }
        
        .gallery-arrow:hover { background: rgba(0, 0, 0, 0.8); }
        .gallery-arrow.prev { left: 10px; }
        .gallery-arrow.next { right: 10px; }
        
        .image-count {
            position: absolute;
            top: 15px;
            left: 15px;
            background: rgba(0, 0, 0, 0.7);
            color: white;
            padding: 6px 12px;
            border-radius: 20px;
            font-size: 12px;
            font-weight: 600;
            z-index: 10;
        }
        
        .no-image {
            display: flex;
            align-items: center;
            justify-content: center;
            height: 100%;
            color: #999;
            font-size: 48px;
        }
        
        .anuncio-content { padding: 15px; }
        
        .anuncio-title {
            font-size: 18px;
            font-weight: 600;
            color: var(--text-primary);
            margin-bottom: 10px;
        }
        
        .anuncio-price {
            font-size: 24px;
            font-weight: bold;
            color: #27ae60;
            margin-bottom: 10px;
        }
        
        .anuncio-location { 
            color: var(--text-secondary); 
            margin-bottom: 10px;
            display: flex;
            align-items: center;
            gap: 5px;
        }
        
        .anuncio-description { 
            color: var(--text-secondary); 
            line-height: 1.5; 
            margin-bottom: 10px;
            display: -webkit-box;
            -webkit-line-clamp: 3;
            -webkit-box-orient: vertical;
            overflow: hidden;
        }
        
        .anuncio-meta {
            display: flex;
            gap: 15px;
            margin-bottom: 10px;
            font-size: 14px;
            color: var(--text-secondary);
        }
        
        .anuncio-meta span {
            display: flex;
            align-items: center;
            gap: 5px;
        }
        
        .anuncio-actions {
            display: flex;
            gap: 10px;
            margin-top: 15px;
            flex-wrap: wrap;
        }
        
        .btn-small {
            padding: 5px 10px;
            font-size: 12px;
        }
        
        .preview-container {
            display: grid;
            grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
            gap: 10px;
            margin-top: 10px;
        }
        
        .preview-item {
            position: relative;
            border: 2px solid var(--border-color);
            border-radius: 5px;
            overflow: hidden;
        }
        
        .preview-item img {
            width: 100%;
            height: 150px;
            object-fit: cover;
        }
        
        .preview-remove {
            position: absolute;
            top: 5px;
            right: 5px;
            background: #e74c3c;
            color: white;
            border: none;
            border-radius: 50%;
            width: 25px;
            height: 25px;
            cursor: pointer;
            font-weight: bold;
        }
        
        .form-row {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
            gap: 15px;
        }
        
        .checkbox-group {
            display: flex;
            align-items: center;
            gap: 10px;
        }
        
        .checkbox-group input[type="checkbox"] {
            width: auto;
        }
        
        .modal {
            display: none;
            position: fixed;
            top: 0;
            left: 0;
            width: 100%;
            height: 100%;
            background: rgba(0, 0, 0, 0.7);
            z-index: 1000;
            align-items: center;
            justify-content: center;
        }
        
        .modal.active { display: flex; }
        
        .modal-content {
            background: var(--bg-card);
            padding: 30px;
            border-radius: 10px;
            max-width: 800px;
            max-height: 90vh;
            overflow-y: auto;
            position: relative;
        }
        
        .modal-close {
            position: absolute;
            top: 15px;
            right: 15px;
            background: #e74c3c;
            color: white;
            border: none;
            border-radius: 50%;
            width: 35px;
            height: 35px;
            cursor: pointer;
            font-size: 20px;
        }

        /* ==========================================
           ESTILOS DAS EXTENSÕES INTEGRADAS
           ========================================== */

        /* Galeria Modal Melhorada */
        .modal-gallery-enhanced {
            position: relative;
            margin: 20px 0;
            background: #f5f5f5;
            border-radius: 10px;
            overflow: hidden;
            max-height: 500px;
        }
        
        .modal-gallery-main-enhanced {
            width: 100%;
            height: 400px;
            display: flex;
            align-items: center;
            justify-content: center;
        }
        
        .modal-gallery-main-enhanced img {
            max-width: 100%;
            max-height: 100%;
            object-fit: contain;
        }
        
        .modal-arrow-enhanced {
            position: absolute;
            top: 50%;
            transform: translateY(-50%);
            background: rgba(0, 0, 0, 0.7);
            color: white;
            border: none;
            width: 45px;
            height: 45px;
            border-radius: 50%;
            cursor: pointer;
            font-size: 18px;
            display: flex;
            align-items: center;
            justify-content: center;
            transition: all 0.3s;
            z-index: 10;
        }
        
        .modal-arrow-enhanced:hover {
            background: rgba(0, 0, 0, 0.9);
            transform: translateY(-50%) scale(1.1);
        }
        
        .modal-prev-enhanced { left: 15px; }
        .modal-next-enhanced { right: 15px; }
        
        .modal-thumbs-enhanced {
            display: flex;
            gap: 10px;
            padding: 15px;
            overflow-x: auto;
            background: rgba(0, 0, 0, 0.05);
        }
        
        .modal-thumbs-enhanced img {
            width: 80px;
            height: 60px;
            object-fit: cover;
            border-radius: 5px;
            cursor: pointer;
            opacity: 0.6;
            transition: all 0.3s;
            border: 2px solid transparent;
        }
        
        .modal-thumbs-enhanced img:hover {
            opacity: 0.8;
            transform: scale(1.05);
        }
        
        .modal-thumbs-enhanced img.active {
            opacity: 1;
            border-color: var(--accent);
        }
        
        .modal-counter-enhanced {
            position: absolute;
            top: 15px;
            left: 15px;
            background: rgba(0, 0, 0, 0.7);
            color: white;
            padding: 8px 15px;
            border-radius: 20px;
            font-weight: 600;
            font-size: 14px;
        }
        
        .modal-info-enhanced {
            padding: 20px 0;
        }
        
        .price-fav-row {
            display: flex;
            justify-content: space-between;
            align-items: center;
            margin-bottom: 20px;
            flex-wrap: wrap;
            gap: 10px;
        }
        
        .big-price {
            font-size: 28px;
            color: #27ae60;
            font-weight: bold;
            margin: 0;
        }
        
        .fav-btn-enhanced {
            white-space: nowrap;
        }
        
        .modal-actions-enhanced {
            display: flex;
            gap: 10px;
            margin-top: 20px;
            flex-wrap: wrap;
        }
        
        /* Notificações Toast */
        .notification-toast {
            position: fixed;
            top: 20px;
            right: -300px;
            background: white;
            padding: 15px 20px;
            border-radius: 8px;
            box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
            display: flex;
            align-items: center;
            gap: 10px;
            z-index: 10000;
            transition: right 0.3s ease;
            max-width: 300px;
        }
        
        .notification-toast.show {
            right: 20px;
        }
        
        .notification-toast.success {
            border-left: 4px solid #27ae60;
            color: #27ae60;
        }
        
        .notification-toast.error {
            border-left: 4px solid #e74c3c;
            color: #e74c3c;
        }
        
        .notification-toast.warning {
            border-left: 4px solid #f39c12;
            color: #f39c12;
        }
        
        .notification-toast i {
            font-size: 20px;
        }
        
        /* Painel Admin */
        .admin-tabs-enhanced {
            display: flex;
            gap: 10px;
            margin-bottom: 20px;
            flex-wrap: wrap;
        }
        
        .admin-tab-btn {
            background: var(--bg-secondary);
            color: var(--text-primary);
            border: 1px solid var(--border-color);
            padding: 10px 20px;
            border-radius: 5px;
            cursor: pointer;
            transition: all 0.3s;
        }
        
        .admin-tab-btn.active,
        .admin-tab-btn:hover {
            background: var(--accent);
            color: white;
            border-color: var(--accent);
        }
        
        .admin-content-enhanced {
            display: none;
        }
        
        .admin-content-enhanced.active {
            display: block;
        }
        
        .stats-grid-enhanced {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
            gap: 20px;
            margin-top: 20px;
        }
        
        .stat-card-enhanced {
            background: var(--bg-secondary);
            padding: 30px;
            border-radius: 10px;
            text-align: center;
            box-shadow: 0 2px 4px var(--shadow);
        }
        
        .stat-card-enhanced i {
            font-size: 40px;
            color: var(--accent);
            margin-bottom: 15px;
        }
        
        .stat-card-enhanced h3 {
            font-size: 36px;
            margin: 10px 0;
            color: var(--text-primary);
        }
        
        .stat-card-enhanced p {
            color: var(--text-secondary);
            margin: 0;
        }
        
        .admin-user-card-enhanced,
        .admin-anuncio-card-enhanced {
            background: var(--bg-secondary);
            padding: 20px;
            border-radius: 8px;
            margin-bottom: 15px;
            box-shadow: 0 2px 4px var(--shadow);
        }
        
        .admin-user-card-enhanced h3,
        .admin-anuncio-card-enhanced h3 {
            margin-bottom: 10px;
            color: var(--text-primary);
        }
        
        .admin-user-info,
        .admin-anuncio-info {
            display: flex;
            flex-wrap: wrap;
            gap: 15px;
            margin-bottom: 10px;
        }
        
        .admin-user-info span,
        .admin-anuncio-info span {
            display: flex;
            align-items: center;
            gap: 5px;
        }
        
        .admin-actions-enhanced {
            display: flex;
            gap: 10px;
            margin-top: 15px;
            flex-wrap: wrap;
        }
        
        .table-responsive-enhanced {
            overflow-x: auto;
        }
        
        .admin-table-enhanced {
            width: 100%;
            border-collapse: collapse;
            background: var(--bg-secondary);
            border-radius: 8px;
            overflow: hidden;
        }
        
        .admin-table-enhanced th,
        .admin-table-enhanced td {
            padding: 12px;
            text-align: left;
            border-bottom: 1px solid var(--border-color);
        }
        
        .admin-table-enhanced th {
            background: var(--accent);
            color: white;
            font-weight: 600;
        }
        
        .admin-table-enhanced tr:hover {
            background: rgba(0, 0, 0, 0.02);
        }
        
        .status-badge {
            padding: 4px 12px;
            border-radius: 12px;
            font-size: 12px;
            font-weight: 600;
        }
        
        .status-badge.ativo {
            background: #d4edda;
            color: #155724;
        }
        
        .status-badge.pendente {
            background: #fff3cd;
            color: #856404;
        }
        
        .status-badge.inativo {
            background: #f8d7da;
            color: #721c24;
        }
        
        .role-badge {
            padding: 4px 12px;
            border-radius: 12px;
            font-size: 12px;
            font-weight: 600;
        }
        
        .role-badge.USER {
            background: #e3f2fd;
            color: #1565c0;
        }
        
        .role-badge.ADMIN {
            background: #f3e5f5;
            color: #7b1fa2;
        }
        
        /* Responsividade Mobile */
        .hamburger-menu-enhanced {
            display: none;
            position: absolute;
            top: 20px;
            right: 20px;
            background: var(--accent);
            color: white;
            border: none;
            width: 45px;
            height: 45px;
            border-radius: 8px;
            font-size: 20px;
            cursor: pointer;
            z-index: 1000;
        }
        
        /* ==========================================
           NOVO PAINEL ADMIN AVANÇADO (FUNCIONALIDADE IMPLEMENTADA)
           ========================================== */
        
        .admin-panel-header {
            display: flex;
            justify-content: space-between;
            align-items: center;
            margin-bottom: 25px;
            flex-wrap: wrap;
            gap: 15px;
        }
        
        .admin-search-filter {
            display: flex;
            gap: 10px;
            flex-wrap: wrap;
            align-items: center;
        }
        
        .admin-search-input {
            padding: 10px 15px;
            border: 2px solid var(--border-color);
            border-radius: 5px;
            font-size: 14px;
            width: 300px;
            transition: border-color 0.3s;
            background: var(--bg-secondary);
            color: var(--text-primary);
        }
        
        .admin-search-input:focus {
            outline: none;
            border-color: var(--accent);
        }
        
        .admin-selection-info {
            background: #f8f9fa;
            padding: 15px;
            border-radius: 5px;
            margin-bottom: 20px;
            display: flex;
            justify-content: space-between;
            align-items: center;
            flex-wrap: wrap;
            gap: 10px;
        }
        
        .admin-selection-info span {
            color: #666;
            font-weight: 500;
        }
        
        .admin-user-table {
            width: 100%;
            border-collapse: collapse;
            margin-top: 20px;
        }
        
        .admin-user-table th,
        .admin-user-table td {
            padding: 15px;
            text-align: left;
            border-bottom: 1px solid var(--border-color);
        }
        
        .admin-user-table th {
            background: #f8f9fa;
            font-weight: 600;
            color: #333;
            position: sticky;
            top: 0;
        }
        
        .admin-user-table tr:hover {
            background: #f8f9fa;
        }
        
        .admin-user-table td {
            color: var(--text-secondary);
        }
        
        .admin-checkbox-cell {
            width: 50px;
        }
        
        .admin-checkbox-cell input[type="checkbox"] {
            width: 18px;
            height: 18px;
            cursor: pointer;
        }
        
        .admin-user-id {
            font-weight: 600;
            color: var(--accent);
        }
        
        .admin-user-email {
            color: #555;
        }
        
        .admin-user-date {
            font-size: 13px;
            color: #999;
        }
        
        .admin-empty-state {
            text-align: center;
            padding: 60px 20px;
            color: #999;
        }
        
        .admin-empty-state i {
            font-size: 64px;
            margin-bottom: 20px;
            opacity: 0.3;
        }
        
        .admin-loading {
            text-align: center;
            padding: 40px;
            color: #999;
        }
        
        .admin-loading i {
            font-size: 48px;
            animation: spin 1s linear infinite;
        }
        
        .admin-delete-modal {
            display: none;
            position: fixed;
            top: 0;
            left: 0;
            width: 100%;
            height: 100%;
            background: rgba(0, 0, 0, 0.7);
            z-index: 1000;
            align-items: center;
            justify-content: center;
        }
        
        .admin-delete-modal.active {
            display: flex;
        }
        
        .admin-modal-content {
            background: var(--bg-card);
            padding: 30px;
            border-radius: 10px;
            max-width: 500px;
            width: 90%;
            box-shadow: 0 10px 30px rgba(0, 0, 0, 0.3);
        }
        
        .admin-modal-header {
            display: flex;
            align-items: center;
            gap: 15px;
            margin-bottom: 20px;
        }
        
        .admin-modal-header i {
            font-size: 48px;
            color: #e74c3c;
        }
        
        .admin-modal-header h3 {
            color: var(--text-primary);
            font-size: 20px;
        }
        
        .admin-modal-body {
            color: var(--text-secondary);
            line-height: 1.6;
            margin-bottom: 25px;
        }
        
        .admin-modal-body strong {
            color: #e74c3c;
            font-weight: 600;
        }
        
        .admin-user-list {
            background: #f8f9fa;
            padding: 15px;
            border-radius: 5px;
            margin: 15px 0;
            max-height: 200px;
            overflow-y: auto;
        }
        
        .admin-user-list-item {
            padding: 8px 0;
            border-bottom: 1px solid var(--border-color);
        }
        
        .admin-user-list-item:last-child {
            border-bottom: none;
        }
        
        .admin-modal-actions {
            display: flex;
            gap: 10px;
            justify-content: flex-end;
        }
        
        @media (max-width: 768px) {
            .admin-search-input {
                width: 100%;
            }
            
            .admin-panel-header {
                flex-direction: column;
                align-items: flex-start;
            }
            
            .admin-search-filter {
                width: 100%;
            }
            
            .admin-user-table {
                font-size: 14px;
            }
            
            .admin-user-table th,
            .admin-user-table td {
                padding: 10px;
            }
            
            .admin-modal-content {
                width: 95%;
                padding: 20px;
            }
            
            .hamburger-menu-enhanced {
                display: block;
            }
            
            .tabs-mobile-enhanced {
                position: fixed;
                top: 0;
                left: -100%;
                width: 280px;
                height: 100vh;
                background: var(--bg-card);
                padding: 80px 20px 20px;
                box-shadow: 2px 0 10px var(--shadow);
                transition: left 0.3s ease;
                z-index: 999;
                overflow-y: auto;
                flex-direction: column;
            }
            
            .tabs-mobile-enhanced.mobile-open {
                left: 0;
            }
            
            .tabs-mobile-enhanced .tab {
                width: 100%;
                margin-bottom: 10px;
            }
            
            .anuncios-grid {
                grid-template-columns: 1fr;
            }
            
            .filter-row {
                grid-template-columns: 1fr;
            }
            
            .form-row {
                grid-template-columns: 1fr;
            }
            
            .modal-content {
                max-width: 95%;
                padding: 20px;
            }
            
            .modal-gallery-main-enhanced {
                height: 300px;
            }
            
            .price-fav-row {
                flex-direction: column;
                align-items: flex-start;
            }
            
            .big-price {
                font-size: 24px;
            }
            
            .admin-tabs-enhanced {
                flex-direction: column;
            }
            
            .admin-tab-btn {
                width: 100%;
            }
            
            .stats-grid-enhanced {
                grid-template-columns: 1fr;
            }
            
            .admin-table-enhanced {
                font-size: 14px;
            }
            
            .admin-table-enhanced th,
            .admin-table-enhanced td {
                padding: 8px;
            }
        }
        
        @media (max-width: 480px) {
            .modal-arrow-enhanced {
                width: 35px;
                height: 35px;
                font-size: 14px;
            }
            
            .modal-prev-enhanced { left: 5px; }
            .modal-next-enhanced { right: 5px; }
            
            .modal-thumbs-enhanced img {
                width: 60px;
                height: 45px;
            }
        }
    </style>
</head>
<body data-theme="light">
    <div class="container">
        <header>
            <h1><i class="fas fa-home"></i> ARendar</h1>
            <p>Plataforma de Arrendamento sem Intermediários</p>
            <div class="user-info" id="userInfo">
                <span><i class="fas fa-user"></i> Visitante</span>
                <button class="theme-toggle" onclick="toggleTheme()">
                    <i class="fas fa-moon"></i> Modo Escuro
                </button>
            </div>
        </header>

        <div class="tabs" id="mainTabs">
            <div class="tab active" onclick="showSection('anuncios')">
                <i class="fas fa-list"></i> Anúncios
            </div>
            <div class="tab" id="loginTab" onclick="showSection('login')">
                <i class="fas fa-sign-in-alt"></i> Login
            </div>
            <div class="tab" id="registerTab" onclick="showSection('register')">
                <i class="fas fa-user-plus"></i> Registar
            </div>
            <div class="tab" id="createTab" style="display:none" onclick="showSection('create')">
                <i class="fas fa-plus-circle"></i> Criar Anúncio
            </div>
            <div class="tab" id="perfilTab" style="display:none" onclick="showSection('perfil')">
                <i class="fas fa-user-circle"></i> Meu Perfil
            </div>
            <div class="tab" id="favoritosTab" style="display:none" onclick="showSection('favoritos')">
                <i class="fas fa-heart"></i> Favoritos
            </div>
            <div class="tab" id="adminTab" style="display:none" onclick="showSection('admin')">
                <i class="fas fa-shield-alt"></i> Admin
            </div>
        </div>

        <!-- SEÇÃO DE ANÚNCIOS COM FILTROS -->
        <div id="anuncios" class="section active">
            <h2><i class="fas fa-bullhorn"></i> Anúncios Disponíveis</h2>
            
            <div class="search-filters">
                <div class="filter-row">
                    <input type="text" id="searchBusca" placeholder="Buscar por título, descrição ou localização...">
                    <select id="searchTipo">
                        <option value="">Todos os tipos</option>
                        <option value="arrendamento">Arrendamento</option>
                        <option value="venda">Venda</option>
                        <option value="saida_inquilino">Saída de Inquilino</option>
                    </select>
                    <select id="searchQuartos">
                        <option value="">Todos os quartos</option>
                        <option value="1">1 quarto</option>
                        <option value="2">2 quartos</option>
                        <option value="3">3 quartos</option>
                        <option value="4">4+ quartos</option>
                    </select>
                </div>
                <div class="filter-row">
                    <input type="number" id="searchPrecoMin" placeholder="Preço mínimo">
                    <input type="number" id="searchPrecoMax" placeholder="Preço máximo">
                    <input type="text" id="searchLocalizacao" placeholder="Localização">
                    <select id="searchOrdenar">
                        <option value="recente">Mais recentes</option>
                        <option value="preco_asc">Preço (menor)</option>
                        <option value="preco_desc">Preço (maior)</option>
                        <option value="mais_visto">Mais vistos</option>
                    </select>
                </div>
                <button class="btn" onclick="aplicarFiltros()">
                    <i class="fas fa-search"></i> Buscar
                </button>
            </div>
            
            <div id="anunciosList" class="anuncios-grid"></div>
        </div>

        <!-- LOGIN -->
        <div id="login" class="section">
            <h2><i class="fas fa-sign-in-alt"></i> Login</h2>
            <div id="loginMessage"></div>
            <form id="loginForm">
                <div class="form-group">
                    <label><i class="fas fa-envelope"></i> Email:</label>
                    <input type="email" id="loginEmail" required>
                </div>
                <div class="form-group">
                    <label><i class="fas fa-lock"></i> Senha:</label>
                    <input type="password" id="loginSenha" required>
                </div>
                <button type="submit" class="btn">Entrar</button>
            </form>
        </div>

        <!-- REGISTO -->
        <div id="register" class="section">
            <h2><i class="fas fa-user-plus"></i> Criar Conta</h2>
            <div id="registerMessage"></div>
            <form id="registerForm">
                <div class="form-group">
                    <label><i class="fas fa-user"></i> Nome Completo:</label>
                    <input type="text" id="registerNome" required>
                </div>
                <div class="form-group">
                    <label><i class="fas fa-envelope"></i> Email:</label>
                    <input type="email" id="registerEmail" required>
                </div>
                <div class="form-group">
                    <label><i class="fas fa-lock"></i> Senha:</label>
                    <input type="password" id="registerSenha" required>
                </div>
                <button type="submit" class="btn">Registar</button>
            </form>
        </div>

        <!-- CRIAR ANÚNCIO -->
        <div id="create" class="section">
            <h2><i class="fas fa-plus-circle"></i> Criar Anúncio</h2>
            <div id="createMessage"></div>
            <form id="createForm">
                <div class="form-group">
                    <label><i class="fas fa-heading"></i> Título:</label>
                    <input type="text" id="createTitulo" required>
                </div>
                
                <div class="form-group">
                    <label><i class="fas fa-align-left"></i> Descrição:</label>
                    <textarea id="createDescricao" required></textarea>
                </div>
                
                <div class="form-row">
                    <div class="form-group">
                        <label><i class="fas fa-money-bill-wave"></i> Preço (Kz/mês):</label>
                        <input type="number" id="createPreco" step="0.01" required>
                    </div>
                    
                    <div class="form-group">
                        <label><i class="fas fa-map-marker-alt"></i> Localização:</label>
                        <input type="text" id="createLocalizacao" required>
                    </div>
                </div>
                
                <div class="form-row">
                    <div class="form-group">
                        <label><i class="fas fa-home"></i> Tipo:</label>
                        <select id="createTipo" onchange="toggleSaidaFields()">
                            <option value="arrendamento">Arrendamento</option>
                            <option value="venda">Venda</option>
                            <option value="saida_inquilino">Saída de Inquilino</option>
                        </select>
                    </div>
                    
                    <div class="form-group">
                        <label><i class="fas fa-ruler-combined"></i> Área (m²):</label>
                        <input type="number" id="createArea" step="0.01">
                    </div>
                </div>
                
                <div class="form-row">
                    <div class="form-group">
                        <label><i class="fas fa-bed"></i> Quartos:</label>
                        <input type="number" id="createQuartos" min="0">
                    </div>
                    
                    <div class="form-group">
                        <label><i class="fas fa-bath"></i> Casas de Banho:</label>
                        <input type="number" id="createCasasBanho" min="0">
                    </div>
                </div>
                
                <!-- CAMPOS PARA SAÍDA DE INQUILINO -->
                <div id="saidaFields" style="display:none;">
                    <div class="form-group">
                        <label><i class="fas fa-calendar"></i> Data de Saída:</label>
                        <input type="date" id="createDataSaida">
                    </div>
                    
                    <div class="form-group checkbox-group">
                        <input type="checkbox" id="createAutorizacao">
                        <label for="createAutorizacao">Tenho autorização do dono para divulgar contacto</label>
                    </div>
                    
                    <div class="form-group">
                        <label><i class="fas fa-phone"></i> Contacto do Dono (opcional):</label>
                        <input type="text" id="createContactoDono">
                    </div>
                </div>
                
                <div class="form-group">
                    <label><i class="fas fa-images"></i> Imagens (máximo 10):</label>
                    <input type="file" id="createImagens" multiple accept="image/jpeg,image/jpg,image/png,image/webp">
                    <div id="previewContainer" class="preview-container"></div>
                </div>
                
                <button type="submit" class="btn btn-success">
                    <i class="fas fa-check"></i> Criar Anúncio
                </button>
            </form>
        </div>

        <!-- MEU PERFIL -->
        <div id="perfil" class="section">
            <h2><i class="fas fa-user-circle"></i> Meu Perfil</h2>
            <h3>Meus Anúncios</h3>
            <div id="meusAnunciosList" class="anuncios-grid"></div>
        </div>

        <!-- FAVORITOS -->
        <div id="favoritos" class="section">
            <h2><i class="fas fa-heart"></i> Meus Favoritos</h2>
            <div id="favoritosList" class="anuncios-grid"></div>
        </div>

        <!-- NOVO PAINEL ADMIN AVANÇADO -->
        <div id="admin" class="section">
            <div class="admin-panel-header">
                <h2><i class="fas fa-shield-alt"></i> Painel Administrativo</h2>
                <div class="admin-search-filter">
                    <input 
                        type="text" 
                        id="adminSearchInput" 
                        class="admin-search-input" 
                        placeholder="Buscar usuários por nome, email ou ID..."
                    >
                    <button class="btn btn-primary" onclick="carregarPainelAdmin()">
                        <i class="fas fa-sync"></i> Atualizar
                    </button>
                </div>
            </div>

            <!-- Estatísticas do Sistema -->
            <div class="stats-grid-enhanced">
                <div class="stat-card-enhanced">
                    <i class="fas fa-users"></i>
                    <h3 id="adminTotalUsers">0</h3>
                    <p>Total de Usuários</p>
                </div>
                <div class="stat-card-enhanced">
                    <i class="fas fa-home"></i>
                    <h3 id="adminTotalAnuncios">0</h3>
                    <p>Total de Anúncios</p>
                </div>
                <div class="stat-card-enhanced">
                    <i class="fas fa-check-circle"></i>
                    <h3 id="adminAnunciosAtivos">0</h3>
                    <p>Anúncios Ativos</p>
                </div>
                <div class="stat-card-enhanced">
                    <i class="fas fa-sign-out-alt"></i>
                    <h3 id="adminAnunciosSaida">0</h3>
                    <p>Saídas de Inquilino</p>
                </div>
            </div>

            <!-- Informações de Seleção -->
            <div class="admin-selection-info" id="adminSelectionInfo" style="display: none;">
                <span id="adminSelectionCount">0 usuários selecionados</span>
                <div style="display: flex; gap: 10px;">
                    <button class="btn btn-secondary btn-small" onclick="limparSelecaoAdmin()">
                        <i class="fas fa-times"></i> Limpar Seleção
                    </button>
                    <button class="btn btn-danger btn-small" onclick="confirmarExclusaoAdmin()" id="adminDeleteBtn" disabled>
                        <i class="fas fa-trash"></i> Excluir Selecionados
                    </button>
                </div>
            </div>

            <!-- Tabela de Usuários -->
            <div id="adminTableContainer"></div>
        </div>
    </div>

    <!-- MODAL DE DETALHES -->
    <div id="detalhesModal" class="modal">
        <div class="modal-content">
            <button class="modal-close" onclick="closeModal()">×</button>
            <div id="detalhesContent"></div>
        </div>
    </div>

    <!-- MODAL DE EXCLUSÃO ADMIN -->
    <div id="adminDeleteModal" class="admin-delete-modal">
        <div class="admin-modal-content">
            <div class="admin-modal-header">
                <i class="fas fa-exclamation-triangle"></i>
                <h3>Confirmar Exclusão</h3>
            </div>
            <div class="admin-modal-body">
                <p>Você está prestes a excluir <strong id="adminDeleteCount">0</strong> usuário(s) permanentemente.</p>
                <p><strong>Esta ação não pode ser desfeita!</strong></p>
                <p>Os seguintes usuários serão excluídos:</p>
                <div class="admin-user-list" id="adminUserListToDelete"></div>
            </div>
            <div class="admin-modal-actions">
                <button class="btn btn-secondary" onclick="fecharModalAdmin()">
                    <i class="fas fa-times"></i> Cancelar
                </button>
                <button class="btn btn-danger" onclick="executarExclusaoAdmin()">
                    <i class="fas fa-trash"></i> Confirmar Exclusão
                </button>
            </div>
        </div>
    </div>

    <script src="/socket.io/socket.io.js"></script>
    <script>
        const socket = io();
        let currentUser = null;
        let selectedFiles = [];
        let currentSlides = {};
        
        // Variáveis para o novo painel admin
        let adminAllUsers = [];
        let adminSelectedUsers = new Set();

        // ==========================================
        // FUNÇÕES BÁSICAS DO SISTEMA ORIGINAL
        // ==========================================
        
        // TEMA ESCURO/CLARO
        function toggleTheme() {
            const body = document.body;
            const currentTheme = body.getAttribute('data-theme');
            const newTheme = currentTheme === 'light' ? 'dark' : 'light';
            
            body.setAttribute('data-theme', newTheme);
            localStorage.setItem('theme', newTheme);
            
            const btn = document.querySelector('.theme-toggle');
            if (newTheme === 'dark') {
                btn.innerHTML = '<i class="fas fa-sun"></i> Modo Claro';
            } else {
                btn.innerHTML = '<i class="fas fa-moon"></i> Modo Escuro';
            }
        }

        // Carregar tema salvo
        const savedTheme = localStorage.getItem('theme') || 'light';
        document.body.setAttribute('data-theme', savedTheme);
        if (savedTheme === 'dark') {
            document.querySelector('.theme-toggle').innerHTML = '<i class="fas fa-sun"></i> Modo Claro';
        }

        function checkAuth() {
            const token = localStorage.getItem('token');
            const user = localStorage.getItem('user');
            
            if (token && user) {
                currentUser = JSON.parse(user);
                updateUI();
            } else {
                currentUser = null;
                updateUI();
            }
        }

        function updateUI() {
            const userInfo = document.getElementById('userInfo');
            const loginTab = document.getElementById('loginTab');
            const registerTab = document.getElementById('registerTab');
            const createTab = document.getElementById('createTab');
            const perfilTab = document.getElementById('perfilTab');
            const favoritosTab = document.getElementById('favoritosTab');
            const adminTab = document.getElementById('adminTab');
            
            const themeBtn = document.querySelector('.theme-toggle');
            
            if (currentUser) {
                userInfo.innerHTML = \`
                    <span><i class="fas fa-user-circle"></i> Olá, <strong>\${currentUser.nome}</strong> <span class="role-badge \${currentUser.role}">\${currentUser.role}</span></span>
                    <div style="display:flex;gap:10px;flex-wrap:wrap;">
                        \${themeBtn.outerHTML}
                        <button class="btn btn-danger" onclick="logout()">
                            <i class="fas fa-sign-out-alt"></i> Sair
                        </button>
                    </div>
                \`;
                loginTab.style.display = 'none';
                registerTab.style.display = 'none';
                createTab.style.display = 'block';
                perfilTab.style.display = 'block';
                favoritosTab.style.display = 'block';
                
                // Mostrar tab admin se for admin
                if (currentUser.role === 'ADMIN') {
                    adminTab.style.display = 'block';
                } else {
                    adminTab.style.display = 'none';
                }
                
                // Adicionar menu mobile
                adicionarMenuMobile();
            } else {
                userInfo.innerHTML = \`
                    <span><i class="fas fa-user"></i> Visitante</span>
                    \${themeBtn.outerHTML}
                \`;
                loginTab.style.display = 'block';
                registerTab.style.display = 'block';
                createTab.style.display = 'none';
                perfilTab.style.display = 'none';
                favoritosTab.style.display = 'none';
                adminTab.style.display = 'none';
            }
        }

        function showSection(section) {
            document.querySelectorAll('.section').forEach(s => s.classList.remove('active'));
            document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
            
            // Remover display: none da seção que vai ser mostrada
            document.getElementById(section).classList.add('active');
            
            // Encontrar a aba correta para ativar
            const tab = document.querySelector(\`.tab[onclick*="\${section}"]\`);
            if (tab) {
                tab.classList.add('active');
            } else {
                // Para as abas do admin que usam botões diferentes
                if (event && event.target) {
                    event.target.classList.add('active');
                }
            }
            
            if (section === 'anuncios') {
                loadAnuncios();
            } else if (section === 'favoritos') {
                loadFavoritos();
            } else if (section === 'perfil') {
                loadMeusAnuncios();
            } else if (section === 'admin') {
                carregarPainelAdmin();
            }
        }

        function toggleSaidaFields() {
            const tipo = document.getElementById('createTipo').value;
            const saidaFields = document.getElementById('saidaFields');
            
            if (tipo === 'saida_inquilino') {
                saidaFields.style.display = 'block';
            } else {
                saidaFields.style.display = 'none';
            }
        }

        // ==========================================
        // FUNÇÕES DO PAINEL ADMIN CORRIGIDAS
        // ==========================================
        
        async function carregarPainelAdmin() {
            if (!currentUser || currentUser.role !== 'ADMIN') {
                mostrarNotificacao('Acesso negado', 'error');
                return;
            }
            
            const container = document.getElementById('adminTableContainer');
            container.innerHTML = '<div class="admin-loading"><i class="fas fa-spinner fa-spin"></i><p>Carregando usuários...</p></div>';
            
            try {
                const [statsRes, usersRes] = await Promise.all([
                    fetch('/api/admin/estatisticas', {
                        headers: { 'Authorization': 'Bearer ' + localStorage.getItem('token') }
                    }),
                    fetch('/api/admin/users', {
                        headers: { 'Authorization': 'Bearer ' + localStorage.getItem('token') }
                    })
                ]);
                
                if (!statsRes.ok) throw new Error('Erro ao carregar estatísticas');
                if (!usersRes.ok) throw new Error('Erro ao carregar usuários');
                
                const statsData = await statsRes.json();
                const usersData = await usersRes.json();
                
                console.log('✅ Dados recebidos:', usersData);
                
                // Atualizar stats
                document.getElementById('adminTotalUsers').textContent = statsData.totalUsuarios || 0;
                document.getElementById('adminTotalAnuncios').textContent = statsData.totalAnuncios || 0;
                document.getElementById('adminAnunciosAtivos').textContent = statsData.anunciosAtivos || 0;
                document.getElementById('adminAnunciosSaida').textContent = statsData.anunciosSaida || 0;
                
                // Atualizar usuários
                adminAllUsers = usersData.users || [];
                atualizarTabelaUsuarios(adminAllUsers);
                
                configurarBuscaAdmin();
                
            } catch (error) {
                console.error('❌ Erro:', error);
                container.innerHTML = \`
                    <div class="admin-empty-state">
                        <i class="fas fa-exclamation-triangle"></i>
                        <p>Erro: \${error.message}</p>
                        <button class="btn" onclick="carregarPainelAdmin()">Tentar Novamente</button>
                    </div>
                \`;
            }
        }

        function atualizarTabelaUsuarios(users) {
            const container = document.getElementById('adminTableContainer');
            
            console.log('📋 Atualizando tabela com:', users ? users.length : 0, 'usuários');
            
            if (!users || users.length === 0) {
                container.innerHTML = \`
                    <div class="admin-empty-state">
                        <i class="fas fa-users-slash"></i>
                        <p>Nenhum usuário encontrado</p>
                    </div>
                \`;
                return;
            }

            const html = \`
                <div class="table-responsive-enhanced">
                    <table class="admin-user-table">
                        <thead>
                            <tr>
                                <th style="width: 50px;">
                                    <input 
                                        type="checkbox" 
                                        id="adminSelectAll" 
                                        onchange="toggleSelectAllAdmin()"
                                    >
                                </th>
                                <th>ID</th>
                                <th>Nome</th>
                                <th>Email</th>
                                <th>Perfil</th>
                                <th>Cadastro</th>
                                <th>Ações</th>
                            </tr>
                        </thead>
                        <tbody>
                            \${users.map(user => \`
                                <tr>
                                    <td>
                                        <input 
                                            type="checkbox" 
                                            class="admin-user-checkbox" 
                                            data-user-id="\${user.id}"
                                            onchange="toggleUserSelectionAdmin(\${user.id})"
                                            \${parseInt(user.id) === parseInt(currentUser.id) ? 'disabled' : ''}
                                        >
                                    </td>
                                    <td><strong>#\${user.id}</strong></td>
                                    <td>\${escapeHtml(user.nome)}</td>
                                    <td>\${escapeHtml(user.email)}</td>
                                    <td>
                                        <span class="role-badge \${user.role}">
                                            \${user.role}
                                        </span>
                                    </td>
                                    <td style="font-size: 12px;">
                                        \${new Date(user.criado_em).toLocaleDateString('pt-PT')}
                                    </td>
                                    <td>
                                        <button 
                                            class="btn btn-danger btn-small" 
                                            onclick="deletarUsuarioIndividual(\${user.id}, '\${escapeHtml(user.nome)}')"
                                            title="Deletar usuário"
                                            \${parseInt(user.id) === parseInt(currentUser.id) ? 'disabled style="opacity:0.5; cursor:not-allowed;"' : ''}
                                        >
                                            <i class="fas fa-trash"></i>
                                        </button>
                                    </td>
                                </tr>
                            \`).join('')}
                        </tbody>
                    </table>
                </div>
            \`;
            
            container.innerHTML = html;
            console.log('✅ Tabela atualizada com sucesso');
        }

        // ✅ SUBSTITUIR FUNÇÃO EXISTENTE POR:
        async function deletarUsuarioIndividual(userId, userName) {
            if (!currentUser) {
                alert('Você precisa estar logado');
                return;
            }
            
            // ✅ CONVERSÃO EXPLÍCITA
            const userIdNum = parseInt(userId, 10);
            const adminIdNum = parseInt(currentUser.id, 10);
            
            console.log('🔍 Verificando:', { userIdNum, adminIdNum, iguais: userIdNum === adminIdNum });
            
            // ✅ VALIDAÇÃO
            if (userIdNum === adminIdNum) {
                alert('❌ ERRO: Você não pode deletar sua própria conta!');
                return;
            }

            if (!confirm(\`Tem certeza que deseja deletar "\${userName}"?\\n\\n⚠️ Esta ação NÃO pode ser desfeita!\`)) {
                return;
            }

            try {
                const response = await fetch(\`/api/admin/users/\${userId}\`, {
                    method: 'DELETE',
                    headers: {
                        'Authorization': 'Bearer ' + localStorage.getItem('token')
                    }
                });

                const data = await response.json();

                if (response.ok) {
                    mostrarNotificacao(\`✅ Usuário "\${userName}" deletado!\`, 'success');
                    await carregarPainelAdmin();
                } else {
                    mostrarNotificacao(\`❌ \${data.error}\`, 'error');
                }
            } catch (error) {
                console.error('Erro:', error);
                mostrarNotificacao('❌ Erro ao deletar', 'error');
            }
        }

        function configurarBuscaAdmin() {
            const searchInput = document.getElementById('adminSearchInput');
            let debounceTimer;
            
            searchInput.addEventListener('input', (e) => {
                clearTimeout(debounceTimer);
                debounceTimer = setTimeout(() => {
                    filtrarUsuariosAdmin(e.target.value);
                }, 300);
            });
        }

        function filtrarUsuariosAdmin(termo) {
            if (!termo.trim()) {
                atualizarTabelaUsuarios(adminAllUsers);
                return;
            }

            const filtrados = adminAllUsers.filter(user => {
                const busca = termo.toLowerCase();
                return (
                    user.nome.toLowerCase().includes(busca) ||
                    user.email.toLowerCase().includes(busca) ||
                    user.id.toString().includes(busca)
                );
            });

            atualizarTabelaUsuarios(filtrados);
        }

        // ✅ SUBSTITUIR FUNÇÃO EXISTENTE POR:
        function toggleSelectAllAdmin() {
            if (!currentUser) return;
            
            const selectAll = document.getElementById('adminSelectAll');
            const checkboxes = document.querySelectorAll('.admin-user-checkbox:not([disabled])');
            const adminIdNum = parseInt(currentUser.id, 10);
            
            console.log(\`Select All: \${selectAll.checked ? 'MARCAR' : 'DESMARCAR'}\`);
            
            checkboxes.forEach(checkbox => {
                const userId = parseInt(checkbox.dataset.userId, 10);
                
                // ✅ NUNCA MARCAR O ADMIN
                if (userId === adminIdNum) {
                    checkbox.checked = false;
                    return;
                }
                
                checkbox.checked = selectAll.checked;
                
                if (selectAll.checked) {
                    adminSelectedUsers.add(userId);
                } else {
                    adminSelectedUsers.delete(userId);
                }
            });
            
            // ✅ GARANTIR REMOÇÃO
            adminSelectedUsers.delete(adminIdNum);
            
            console.log('Selecionados:', Array.from(adminSelectedUsers));
            
            atualizarInfoSelecaoAdmin();
        }

        // ✅ SUBSTITUIR FUNÇÃO EXISTENTE POR:
        function toggleUserSelectionAdmin(userId) {
            if (!currentUser) return;
            
            // ✅ CONVERSÃO
            const userIdNum = parseInt(userId, 10);
            const adminIdNum = parseInt(currentUser.id, 10);
            
            console.log('🔍 Toggle:', { userIdNum, adminIdNum });
            
            // ✅ IMPEDIR SELEÇÃO DO ADMIN
            if (userIdNum === adminIdNum) {
                alert('❌ Você não pode selecionar sua própria conta!');
                
                // ✅ GARANTIR DESMARCAÇÃO
                const checkbox = document.querySelector(\`.admin-user-checkbox[data-user-id="\${userId}"]\`);
                if (checkbox) checkbox.checked = false;
                
                adminSelectedUsers.delete(userIdNum);
                return;
            }
            
            // ✅ TOGGLE NORMAL
            if (adminSelectedUsers.has(userIdNum)) {
                adminSelectedUsers.delete(userIdNum);
            } else {
                adminSelectedUsers.add(userIdNum);
            }
            
            atualizarInfoSelecaoAdmin();
            atualizarCheckboxSelectAllAdmin();
        }

        function atualizarCheckboxSelectAllAdmin() {
            const selectAll = document.getElementById('adminSelectAll');
            if (!selectAll) return;
            
            const checkboxes = document.querySelectorAll('.admin-user-checkbox:not([disabled])');
            if (checkboxes.length === 0) return;
            
            const allChecked = Array.from(checkboxes).every(cb => cb.checked);
            const someChecked = Array.from(checkboxes).some(cb => cb.checked);
            
            selectAll.checked = allChecked;
            selectAll.indeterminate = someChecked && !allChecked;
        }

        function atualizarInfoSelecaoAdmin() {
            const info = document.getElementById('adminSelectionInfo');
            const count = document.getElementById('adminSelectionCount');
            const deleteBtn = document.getElementById('adminDeleteBtn');
            
            if (adminSelectedUsers.size > 0) {
                info.style.display = 'flex';
                count.textContent = \`\${adminSelectedUsers.size} usuário(s) selecionado(s)\`;
                deleteBtn.disabled = false;
            } else {
                info.style.display = 'none';
                deleteBtn.disabled = true;
            }
        }

        function limparSelecaoAdmin() {
            adminSelectedUsers.clear();
            document.querySelectorAll('.admin-user-checkbox').forEach(cb => cb.checked = false);
            const selectAll = document.getElementById('adminSelectAll');
            if (selectAll) {
                selectAll.checked = false;
                selectAll.indeterminate = false;
            }
            atualizarInfoSelecaoAdmin();
        }

        // ✅ SUBSTITUIR FUNÇÃO EXISTENTE POR:
        function validarExclusaoEmLote() {
            if (!currentUser) return false;
            
            const adminIdNum = parseInt(currentUser.id, 10);
            const selectedArray = Array.from(adminSelectedUsers);
            
            console.log('🔍 Validando:', { adminIdNum, selecionados: selectedArray });
            
            // ✅ VERIFICAR SE ADMIN ESTÁ NA LISTA
            const adminNaLista = selectedArray.some(id => parseInt(id, 10) === adminIdNum);
            
            if (adminNaLista) {
                alert('❌ ERRO: Sua conta está na lista!\\n\\nVocê não pode deletar sua própria conta.');
                
                // ✅ REMOVER E DESMARCAR
                adminSelectedUsers.delete(adminIdNum);
                const checkbox = document.querySelector(\`.admin-user-checkbox[data-user-id="\${adminIdNum}"]\`);
                if (checkbox) checkbox.checked = false;
                
                atualizarInfoSelecaoAdmin();
                return false;
            }
            
            return true;
        }

        // Exclusão de usuários
        function confirmarExclusaoAdmin() {
            if (!validarExclusaoEmLote()) {
                console.error('Validação falhou');
                return;
            }
            
            if (adminSelectedUsers.size === 0) return;
            
            const deleteCount = document.getElementById('adminDeleteCount');
            const userList = document.getElementById('adminUserListToDelete');
            
            deleteCount.textContent = adminSelectedUsers.size;
            
            const usersToDelete = adminAllUsers.filter(u => adminSelectedUsers.has(u.id));
            userList.innerHTML = usersToDelete.map(user => \`
                <div class="admin-user-list-item">
                    <strong>#\${user.id}</strong> - \${escapeHtml(user.nome)} (\${escapeHtml(user.email)})
                </div>
            \`).join('');
            
            document.getElementById('adminDeleteModal').classList.add('active');
        }

        // ✅ SUBSTITUIR FUNÇÃO EXISTENTE POR:
        async function executarExclusaoAdmin() {
            if (!validarExclusaoEmLote()) {
                console.error('Validação falhou');
                return;
            }
            
            // ✅ CONVERTER PARA NÚMEROS
            const usersToDelete = Array.from(adminSelectedUsers).map(id => parseInt(id, 10));
            
            console.log('📤 Deletando:', usersToDelete);
            
            try {
                const response = await fetch('/api/admin/users/batch-delete', {
                    method: 'POST',
                    headers: {
                        'Authorization': 'Bearer ' + localStorage.getItem('token'),
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({ userIds: usersToDelete })
                });

                const data = await response.json();

                if (response.ok) {
                    mostrarNotificacao(\`✅ \${data.deleted} usuário(s) excluído(s)!\`, 'success');
                } else {
                    mostrarNotificacao(\`❌ \${data.error}\`, 'error');
                }
            } catch (error) {
                console.error('Erro:', error);
                mostrarNotificacao('❌ Erro de conexão', 'error');
            }

            fecharModalAdmin();
            limparSelecaoAdmin();
            await carregarPainelAdmin();
        }

        function fecharModalAdmin() {
            document.getElementById('adminDeleteModal').classList.remove('active');
        }

        // ==========================================
        // FUNÇÕES DAS EXTENSÕES INTEGRADAS
        // ==========================================
        
        // Galeria modal melhorada (substitui a original)
        window.verDetalhes = async function(id) {
            try {
                const response = await fetch(\`/api/anuncios/\${id}\`);
                const data = await response.json();
                if (!response.ok) return alert('Erro ao carregar detalhes');
                
                const anuncio = data.anuncio;
                let isFavorito = false;
                
                // Verificar se é favorito
                if (currentUser) {
                    try {
                        const favResponse = await fetch('/api/favoritos', {
                            headers: { 'Authorization': 'Bearer ' + localStorage.getItem('token') }
                        });
                        const favData = await favResponse.json();
                        isFavorito = favData.anuncios.some(a => a.id === anuncio.id);
                    } catch (e) {
                        console.log('Erro ao verificar favoritos:', e);
                    }
                }
                
                // HTML da galeria melhorada
                let galleryHTML = '';
                if (anuncio.imagens && anuncio.imagens.length > 0) {
                    galleryHTML = \`
                        <div class="modal-gallery-enhanced" id="modalGalleryEnhanced">
                            <div class="modal-gallery-main-enhanced">
                                <img src="\${anuncio.imagens[0]}" id="modalMainImageEnhanced" alt="\${anuncio.titulo}">
                            </div>
                            \${anuncio.imagens.length > 1 ? \`
                                <button class="modal-arrow-enhanced modal-prev-enhanced" id="modalPrevEnhanced">
                                    <i class="fas fa-chevron-left"></i>
                                </button>
                                <button class="modal-arrow-enhanced modal-next-enhanced" id="modalNextEnhanced">
                                    <i class="fas fa-chevron-right"></i>
                                </button>
                                <div class="modal-thumbs-enhanced" id="modalThumbsEnhanced">
                                    \${anuncio.imagens.map((img, i) => 
                                        \`<img src="\${img}" data-index="\${i}" class="\${i === 0 ? 'active' : ''}">\`
                                    ).join('')}
                                </div>
                                <div class="modal-counter-enhanced">\${1}/\${anuncio.imagens.length}</div>
                            \` : ''}
                        </div>
                    \`;
                } else {
                    galleryHTML = '<div class="no-image"><i class="fas fa-image"></i></div>';
                }
                
                let contactoInfo = '';
                if (anuncio.tipo === 'saida_inquilino') {
                    if (anuncio.autorizacao_contacto && anuncio.contacto_dono) {
                        contactoInfo = \`<p><strong>Contacto do dono:</strong> \${anuncio.contacto_dono}</p>\`;
                    } else if (!anuncio.autorizacao_contacto) {
                        contactoInfo = \`
                            <p><i class="fas fa-info-circle"></i> O inquilino não tem autorização para divulgar o contacto do dono.</p>
                            <button class="btn" onclick="pedirContacto(\${anuncio.id})">Pedir Contacto</button>
                        \`;
                    }
                }
                
                const detalhesHTML = \`
                    <h2>\${anuncio.titulo}</h2>
                    \${galleryHTML}
                    <div class="modal-info-enhanced">
                        <div class="price-fav-row">
                            <p class="big-price">
                                <i class="fas fa-money-bill-wave"></i> \${parseFloat(anuncio.preco).toFixed(2)} Kz/mês
                            </p>
                            \${currentUser ? \`
                                <button class="btn \${isFavorito ? 'btn-danger' : 'btn-success'} fav-btn-enhanced" 
                                        onclick="toggleFavoritoEnhanced(\${anuncio.id}, \${isFavorito})" id="favBtnEnhanced">
                                    <i class="fas fa-heart"></i> \${isFavorito ? 'Remover' : 'Favoritar'}
                                </button>
                            \` : ''}
                        </div>
                        <p><strong><i class="fas fa-map-marker-alt"></i> Localização:</strong> \${anuncio.localizacao}</p>
                        <p><strong><i class="fas fa-tag"></i> Tipo:</strong> \${anuncio.tipo}</p>
                        \${anuncio.area ? \`<p><strong><i class="fas fa-ruler-combined"></i> Área:</strong> \${anuncio.area}m²</p>\` : ''}
                        \${anuncio.quartos ? \`<p><strong><i class="fas fa-bed"></i> Quartos:</strong> \${anuncio.quartos}</p>\` : ''}
                        \${anuncio.casas_banho ? \`<p><strong><i class="fas fa-bath"></i> Casas de Banho:</strong> \${anuncio.casas_banho}</p>\` : ''}
                        \${anuncio.data_saida ? \`<p><strong><i class="fas fa-calendar"></i> Data de Saída:</strong> \${new Date(anuncio.data_saida).toLocaleDateString('pt-PT')}</p>\` : ''}
                        \${contactoInfo}
                        <p><strong><i class="fas fa-align-left"></i> Descrição:</strong></p>
                        <p>\${anuncio.descricao}</p>
                        <p><strong><i class="fas fa-user"></i> Anunciante:</strong> \${anuncio.autor_nome}</p>
                        <p><strong><i class="fas fa-envelope"></i> Email:</strong> \${anuncio.autor_email}</p>
                        <p><small><i class="fas fa-eye"></i> \${anuncio.visualizacoes} visualizações</small></p>
                        
                        \${currentUser && currentUser.id === anuncio.user_id ? \`
                            <div class="modal-actions-enhanced">
                                <button class="btn" onclick="editarAnuncioEnhanced(\${anuncio.id})">
                                    <i class="fas fa-edit"></i> Editar
                                </button>
                                <button class="btn btn-danger" onclick="deletarAnuncio(\${anuncio.id})">
                                    <i class="fas fa-trash"></i> Deletar
                                </button>
                            </div>
                        \` : ''}
                        
                        \${currentUser && currentUser.role === 'ADMIN' ? \`
                            <div class="modal-actions-enhanced">
                                <button class="btn btn-warning" onclick="deletarAnuncioComoAdmin(\${anuncio.id})">
                                    <i class="fas fa-trash"></i> Deletar como Admin
                                </button>
                            </div>
                        \` : ''}
                    </div>
                \`;
                
                document.getElementById('detalhesContent').innerHTML = detalhesHTML;
                document.getElementById('detalhesModal').classList.add('active');
                
                // ✅ INICIALIZAR GALERIA APRIMORADA
                if (anuncio.imagens && anuncio.imagens.length > 1) {
                    inicializarGaleriaModalEnhanced(anuncio.imagens);
                }
                
            } catch (error) {
                console.error('Erro ao carregar detalhes:', error);
                alert('Erro ao carregar detalhes do anúncio');
            }
        };

        function inicializarGaleriaModalEnhanced(imagens) {
            let currentIndex = 0;
            const mainImage = document.getElementById('modalMainImageEnhanced');
            const prevBtn = document.getElementById('modalPrevEnhanced');
            const nextBtn = document.getElementById('modalNextEnhanced');
            const thumbs = document.querySelectorAll('#modalThumbsEnhanced img');
            const counter = document.querySelector('.modal-counter-enhanced');
            
            function updateImage(index) {
                currentIndex = index;
                mainImage.src = imagens[index];
                
                thumbs.forEach((thumb, i) => {
                    thumb.classList.toggle('active', i === index);
                });
                
                if (counter) {
                    counter.textContent = \`\${index + 1}/\${imagens.length}\`;
                }
            }
            
            if (prevBtn) {
                prevBtn.onclick = (e) => {
                    e.stopPropagation();
                    const newIndex = currentIndex > 0 ? currentIndex - 1 : imagens.length - 1;
                    updateImage(newIndex);
                };
            }
            
            if (nextBtn) {
                nextBtn.onclick = (e) => {
                    e.stopPropagation();
                    const newIndex = currentIndex < imagens.length - 1 ? currentIndex + 1 : 0;
                    updateImage(newIndex);
                };
            }
            
            thumbs.forEach((thumb, index) => {
                thumb.onclick = (e) => {
                    e.stopPropagation();
                    updateImage(index);
                };
            });
            
            // Navegação por teclado
            const keyHandler = (e) => {
                if (!document.getElementById('detalhesModal').classList.contains('active')) return;
                if (e.key === 'ArrowLeft' && prevBtn) prevBtn.click();
                if (e.key === 'ArrowRight' && nextBtn) nextBtn.click();
                if (e.key === 'Escape') closeModal();
            };
            
            document.removeEventListener('keydown', window.modalKeyHandler);
            window.modalKeyHandler = keyHandler;
            document.addEventListener('keydown', keyHandler);
        }

        // Sistema de favoritos melhorado
        window.toggleFavoritoEnhanced = async function(anuncioId, isFavorito) {
            if (!currentUser) {
                alert('Faça login para adicionar favoritos');
                return;
            }

            try {
                const method = isFavorito ? 'DELETE' : 'POST';
                const response = await fetch(\`/api/favoritos/\${anuncioId}\`, {
                    method: method,
                    headers: {
                        'Authorization': 'Bearer ' + localStorage.getItem('token')
                    }
                });

                if (response.ok) {
                    const btn = document.getElementById('favBtnEnhanced');
                    if (btn) {
                        if (isFavorito) {
                            btn.className = 'btn btn-success fav-btn-enhanced';
                            btn.innerHTML = '<i class="fas fa-heart"></i> Favoritar';
                            btn.onclick = () => toggleFavoritoEnhanced(anuncioId, false);
                        } else {
                            btn.className = 'btn btn-danger fav-btn-enhanced';
                            btn.innerHTML = '<i class="fas fa-heart"></i> Remover';
                            btn.onclick = () => toggleFavoritoEnhanced(anuncioId, true);
                        }
                    }
                    
                    // Atualizar lista de favoritos se estiver visível
                    if (document.getElementById('favoritos').classList.contains('active')) {
                        loadFavoritos();
                    }
                    
                    // Mostrar feedback visual
                    mostrarNotificacao(isFavorito ? 'Removido dos favoritos' : 'Adicionado aos favoritos', 'success');
                }
            } catch (error) {
                console.error('Erro ao atualizar favorito:', error);
                mostrarNotificacao('Erro ao atualizar favorito', 'error');
            }
        };

        // Sistema de notificações toast
        function mostrarNotificacao(mensagem, tipo = 'success') {
            const notification = document.createElement('div');
            notification.className = \`notification-toast \${tipo}\`;
            notification.innerHTML = \`
                <i class="fas fa-\${tipo === 'success' ? 'check-circle' : tipo === 'error' ? 'exclamation-circle' : 'exclamation-triangle'}"></i>
                \${mensagem}
            \`;
            document.body.appendChild(notification);
            
            setTimeout(() => notification.classList.add('show'), 10);
            setTimeout(() => {
                notification.classList.remove('show');
                setTimeout(() => notification.remove(), 300);
            }, 3000);
        }

        // Edição de anúncios
        window.editarAnuncioEnhanced = async function(id) {
            try {
                const response = await fetch(\`/api/anuncios/\${id}\`);
                const data = await response.json();
                const anuncio = data.anuncio;
                
                // Fechar modal
                closeModal();
                
                // Ir para seção de criar
                showSection('create');
                
                // Preencher formulário
                document.getElementById('createTitulo').value = anuncio.titulo;
                document.getElementById('createDescricao').value = anuncio.descricao;
                document.getElementById('createPreco').value = anuncio.preco;
                document.getElementById('createLocalizacao').value = anuncio.localizacao;
                document.getElementById('createTipo').value = anuncio.tipo;
                document.getElementById('createArea').value = anuncio.area || '';
                document.getElementById('createQuartos').value = anuncio.quartos || '';
                document.getElementById('createCasasBanho').value = anuncio.casas_banho || '';
                
                if (anuncio.tipo === 'saida_inquilino') {
                    document.getElementById('saidaFields').style.display = 'block';
                    document.getElementById('createDataSaida').value = anuncio.data_saida || '';
                    document.getElementById('createAutorizacao').checked = anuncio.autorizacao_contacto;
                    document.getElementById('createContactoDono').value = anuncio.contacto_dono || '';
                }
                
                // Mudar título e botão
                document.querySelector('#create h2').innerHTML = '<i class="fas fa-edit"></i> Editar Anúncio';
                const submitBtn = document.querySelector('#createForm button[type="submit"]');
                submitBtn.innerHTML = '<i class="fas fa-save"></i> Salvar Alterações';
                submitBtn.className = 'btn btn-success';
                
                // Adicionar botão cancelar
                let cancelBtn = document.getElementById('cancelEditBtn');
                if (!cancelBtn) {
                    cancelBtn = document.createElement('button');
                    cancelBtn.id = 'cancelEditBtn';
                    cancelBtn.type = 'button';
                    cancelBtn.className = 'btn btn-danger';
                    cancelBtn.style.marginLeft = '10px';
                    cancelBtn.innerHTML = '<i class="fas fa-times"></i> Cancelar';
                    cancelBtn.onclick = cancelarEdicao;
                    submitBtn.parentNode.appendChild(cancelBtn);
                }
                
                // Alterar submit do formulário
                const form = document.getElementById('createForm');
                form.dataset.editMode = 'true';
                form.dataset.editId = id;
                
                mostrarNotificacao('Modo de edição ativado', 'success');
                
            } catch (error) {
                console.error('Erro ao carregar anúncio para edição:', error);
                mostrarNotificacao('Erro ao carregar dados do anúncio', 'error');
            }
        };

        function cancelarEdicao() {
            const form = document.getElementById('createForm');
            form.reset();
            delete form.dataset.editMode;
            delete form.dataset.editId;
            
            document.querySelector('#create h2').innerHTML = '<i class="fas fa-plus-circle"></i> Criar Anúncio';
            const submitBtn = document.querySelector('#createForm button[type="submit"]');
            submitBtn.innerHTML = '<i class="fas fa-check"></i> Criar Anúncio';
            
            const cancelBtn = document.getElementById('cancelEditBtn');
            if (cancelBtn) cancelBtn.remove();
            
            document.getElementById('saidaFields').style.display = 'none';
            document.getElementById('previewContainer').innerHTML = '';
        }

        // Interceptar submit do formulário para edição
        document.getElementById('createForm').addEventListener('submit', async function(e) {
            if (this.dataset.editMode === 'true') {
                e.preventDefault();
                e.stopPropagation();
                
                const id = this.dataset.editId;
                const formData = new FormData();
                formData.append('titulo', document.getElementById('createTitulo').value);
                formData.append('descricao', document.getElementById('createDescricao').value);
                formData.append('preco', document.getElementById('createPreco').value);
                formData.append('localizacao', document.getElementById('createLocalizacao').value);
                formData.append('tipo', document.getElementById('createTipo').value);
                formData.append('area', document.getElementById('createArea').value || '');
                formData.append('quartos', document.getElementById('createQuartos').value || '');
                formData.append('casas_banho', document.getElementById('createCasasBanho').value || '');
                
                if (document.getElementById('createTipo').value === 'saida_inquilino') {
                    formData.append('data_saida', document.getElementById('createDataSaida').value || '');
                    formData.append('autorizacao_contacto', document.getElementById('createAutorizacao').checked);
                    formData.append('contacto_dono', document.getElementById('createContactoDono').value || '');
                }
                
                const files = document.getElementById('createImagens').files;
                for (let i = 0; i < files.length; i++) {
                    formData.append('imagens', files[i]);
                }
                
                try {
                    const response = await fetch(\`/api/anuncios/\${id}\`, {
                        method: 'PUT',
                        headers: {
                            'Authorization': 'Bearer ' + localStorage.getItem('token')
                        },
                        body: formData
                    });
                    
                    const data = await response.json();
                    
                    if (response.ok) {
                        mostrarNotificacao('Anúncio atualizado com sucesso!', 'success');
                        cancelarEdicao();
                        showSection('perfil');
                        loadMeusAnuncios();
                    } else {
                        mostrarNotificacao(data.error || 'Erro ao atualizar anúncio', 'error');
                    }
                } catch (error) {
                    console.error('Erro ao atualizar:', error);
                    mostrarNotificacao('Erro ao atualizar anúncio', 'error');
                }
                
                return false;
            }
        }, true);

        // Responsividade Mobile
        function adicionarMenuMobile() {
            const header = document.querySelector('header');
            let hamburger = document.getElementById('hamburgerMenu');
            
            if (!hamburger) {
                hamburger = document.createElement('button');
                hamburger.id = 'hamburgerMenu';
                hamburger.className = 'hamburger-menu-enhanced';
                hamburger.innerHTML = '<i class="fas fa-bars"></i>';
                hamburger.onclick = toggleMenuMobile;
                header.appendChild(hamburger);
            }
            
            const tabs = document.querySelector('.tabs');
            tabs.classList.add('tabs-mobile-enhanced');
        }

        window.toggleMenuMobile = function() {
            const tabs = document.querySelector('.tabs');
            tabs.classList.toggle('mobile-open');
            
            const icon = document.querySelector('#hamburgerMenu i');
            icon.className = tabs.classList.contains('mobile-open') ? 'fas fa-times' : 'fas fa-bars';
        };

        // Fechar menu ao clicar em uma aba
        document.querySelectorAll('.tab').forEach(tab => {
            tab.addEventListener('click', () => {
                if (window.innerWidth <= 768) {
                    const tabs = document.querySelector('.tabs');
                    tabs.classList.remove('mobile-open');
                    document.querySelector('#hamburgerMenu i').className = 'fas fa-bars';
                }
            });
        });

        // ==========================================
        // FUNÇÕES RESTANTES DO SISTEMA ORIGINAL
        // ==========================================
        
        function createGallery(anuncio) {
            if (!anuncio.imagens || anuncio.imagens.length === 0) {
                return '<div class="no-image"><i class="fas fa-image"></i></div>';
            }

            const galleryId = 'gallery-' + anuncio.id;
            let html = \`
                <div class="anuncio-gallery" id="\${galleryId}">
                    <div class="gallery-main">
            \`;

            anuncio.imagens.forEach((img, index) => {
                html += \`<img src="\${img}" alt="\${anuncio.titulo}" loading="lazy">\`;
            });

            html += '</div>';

            if (anuncio.imagens.length > 1) {
                html += \`
                    <button class="gallery-arrow prev" onclick="navigateGallery('\${galleryId}', -1)">
                        <i class="fas fa-chevron-left"></i>
                    </button>
                    <button class="gallery-arrow next" onclick="navigateGallery('\${galleryId}', 1)">
                        <i class="fas fa-chevron-right"></i>
                    </button>
                    <div class="gallery-nav">
                \`;

                anuncio.imagens.forEach((_, index) => {
                    html += \`<span class="gallery-dot \${index === 0 ? 'active' : ''}" onclick="goToSlide('\${galleryId}', \${index})"></span>\`;
                });

                html += '</div>';
            }

            html += \`<span class="image-count"><i class="fas fa-images"></i> \${anuncio.imagens.length}</span></div>\`;

            return html;
        }

        function navigateGallery(galleryId, direction) {
            const gallery = document.getElementById(galleryId);
            if (!gallery) return;
            
            const main = gallery.querySelector('.gallery-main');
            const images = main.querySelectorAll('img');
            const dots = gallery.querySelectorAll('.gallery-dot');
            
            if (!currentSlides[galleryId]) currentSlides[galleryId] = 0;
            
            currentSlides[galleryId] += direction;
            
            if (currentSlides[galleryId] < 0) {
                currentSlides[galleryId] = images.length - 1;
            } else if (currentSlides[galleryId] >= images.length) {
                currentSlides[galleryId] = 0;
            }
            
            main.style.transform = \`translateX(-\${currentSlides[galleryId] * 100}%)\`;
            
            dots.forEach((dot, index) => {
                dot.classList.toggle('active', index === currentSlides[galleryId]);
            });
        }

        function goToSlide(galleryId, index) {
            const gallery = document.getElementById(galleryId);
            if (!gallery) return;
            
            const main = gallery.querySelector('.gallery-main');
            const dots = gallery.querySelectorAll('.gallery-dot');
            
            currentSlides[galleryId] = index;
            main.style.transform = \`translateX(-\${index * 100}%)\`;
            
            dots.forEach((dot, i) => {
                dot.classList.toggle('active', i === index);
            });
        }

        socket.on('anuncio_criado', (data) => {
            console.log('Novo anúncio criado:', data);
            loadAnuncios();
        });

        document.getElementById('loginForm').addEventListener('submit', async (e) => {
            e.preventDefault();
            
            const email = document.getElementById('loginEmail').value;
            const senha = document.getElementById('loginSenha').value;
            
            try {
                const response = await fetch('/api/auth/login', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ email, senha })
                });
                
                const data = await response.json();
                
                if (response.ok) {
                    localStorage.setItem('token', data.token);
                    localStorage.setItem('user', JSON.stringify(data.user));
                    currentUser = data.user;
                    
                    document.getElementById('loginMessage').innerHTML = 
                        '<div class="alert alert-success"><i class="fas fa-check-circle"></i> Login efetuado com sucesso!</div>';
                    
                    setTimeout(() => {
                        updateUI();
                        showSection('anuncios');
                        document.getElementById('loginForm').reset();
                    }, 1000);
                } else {
                    document.getElementById('loginMessage').innerHTML = 
                        \`<div class="alert alert-error"><i class="fas fa-exclamation-circle"></i> \${data.error}</div>\`;
                }
            } catch (error) {
                document.getElementById('loginMessage').innerHTML = 
                    '<div class="alert alert-error"><i class="fas fa-exclamation-circle"></i> Erro ao fazer login</div>';
            }
        });

        document.getElementById('registerForm').addEventListener('submit', async (e) => {
            e.preventDefault();
            
            const nome = document.getElementById('registerNome').value;
            const email = document.getElementById('registerEmail').value;
            const senha = document.getElementById('registerSenha').value;
            
            try {
                const response = await fetch('/api/auth/register', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ nome, email, senha })
                });
                
                const data = await response.json();
                
                if (response.ok) {
                    localStorage.setItem('token', data.token);
                    localStorage.setItem('user', JSON.stringify(data.user));
                    currentUser = data.user;
                    
                    document.getElementById('registerMessage').innerHTML = 
                        '<div class="alert alert-success"><i class="fas fa-check-circle"></i> Conta criada com sucesso!</div>';
                    
                    setTimeout(() => {
                        updateUI();
                        showSection('anuncios');
                        document.getElementById('registerForm').reset();
                    }, 1000);
                } else {
                    document.getElementById('registerMessage').innerHTML = 
                        \`<div class="alert alert-error"><i class="fas fa-exclamation-circle"></i> \${data.error}</div>\`;
                }
            } catch (error) {
                document.getElementById('registerMessage').innerHTML = 
                    '<div class="alert alert-error"><i class="fas fa-exclamation-circle"></i> Erro ao criar conta</div>';
            }
        });

        document.getElementById('createImagens').addEventListener('change', (e) => {
            const files = Array.from(e.target.files);
            
            if (files.length > 10) {
                alert('Máximo de 10 imagens permitido');
                e.target.value = '';
                return;
            }
            
            selectedFiles = files;
            const previewContainer = document.getElementById('previewContainer');
            previewContainer.innerHTML = '';
            
            files.forEach((file, index) => {
                const reader = new FileReader();
                reader.onload = (e) => {
                    const div = document.createElement('div');
                    div.className = 'preview-item';
                    div.innerHTML = \`
                        <img src="\${e.target.result}" alt="Preview">
                        <button type="button" class="preview-remove" onclick="removeImage(\${index})">×</button>
                    \`;
                    previewContainer.appendChild(div);
                };
                reader.readAsDataURL(file);
            });
        });

        function removeImage(index) {
            selectedFiles.splice(index, 1);
            const dataTransfer = new DataTransfer();
            selectedFiles.forEach(file => dataTransfer.items.add(file));
            document.getElementById('createImagens').files = dataTransfer.files;
            document.getElementById('createImagens').dispatchEvent(new Event('change'));
        }

        document.getElementById('createForm').addEventListener('submit', async function(e) {
            if (this.dataset.editMode !== 'true') {
                e.preventDefault();
                
                const formData = new FormData();
                formData.append('titulo', document.getElementById('createTitulo').value);
                formData.append('descricao', document.getElementById('createDescricao').value);
                formData.append('preco', document.getElementById('createPreco').value);
                formData.append('localizacao', document.getElementById('createLocalizacao').value);
                formData.append('tipo', document.getElementById('createTipo').value);
                formData.append('area', document.getElementById('createArea').value || '');
                formData.append('quartos', document.getElementById('createQuartos').value || '');
                formData.append('casas_banho', document.getElementById('createCasasBanho').value || '');
                
                // Campos de saída de inquilino
                if (document.getElementById('createTipo').value === 'saida_inquilino') {
                    formData.append('data_saida', document.getElementById('createDataSaida').value || '');
                    formData.append('autorizacao_contacto', document.getElementById('createAutorizacao').checked);
                    formData.append('contacto_dono', document.getElementById('createContactoDono').value || '');
                }
                
                const files = document.getElementById('createImagens').files;
                for (let i = 0; i < files.length; i++) {
                    formData.append('imagens', files[i]);
                }
                
                try {
                    const response = await fetch('/api/anuncios', {
                        method: 'POST',
                        headers: {
                            'Authorization': 'Bearer ' + localStorage.getItem('token')
                        },
                        body: formData
                    });
                    
                    const data = await response.json();
                    
                    if (response.ok) {
                        document.getElementById('createMessage').innerHTML = 
                            '<div class="alert alert-success"><i class="fas fa-check-circle"></i> Anúncio criado com sucesso!</div>';
                        
                        setTimeout(() => {
                            document.getElementById('createForm').reset();
                            document.getElementById('previewContainer').innerHTML = '';
                            document.getElementById('saidaFields').style.display = 'none';
                            showSection('anuncios');
                        }, 1500);
                    } else {
                        document.getElementById('createMessage').innerHTML = 
                            \`<div class="alert alert-error"><i class="fas fa-exclamation-circle"></i> \${data.error}</div>\`;
                    }
                } catch (error) {
                    document.getElementById('createMessage').innerHTML = 
                        '<div class="alert alert-error"><i class="fas fa-exclamation-circle"></i> Erro ao criar anúncio</div>';
                }
            }
        });

        function aplicarFiltros() {
            const params = new URLSearchParams();
            
            const busca = document.getElementById('searchBusca').value;
            const tipo = document.getElementById('searchTipo').value;
            const quartos = document.getElementById('searchQuartos').value;
            const precoMin = document.getElementById('searchPrecoMin').value;
            const precoMax = document.getElementById('searchPrecoMax').value;
            const localizacao = document.getElementById('searchLocalizacao').value;
            const ordenar = document.getElementById('searchOrdenar').value;
            
            if (busca) params.append('busca', busca);
            if (tipo) params.append('tipo', tipo);
            if (quartos) params.append('quartos', quartos);
            if (precoMin) params.append('precoMin', precoMin);
            if (precoMax) params.append('precoMax', precoMax);
            if (localizacao) params.append('localizacao', localizacao);
            if (ordenar) params.append('ordenar', ordenar);
            
            loadAnuncios(params.toString());
        }

        async function loadAnuncios(filters = '') {
            try {
                const url = filters ? \`/api/anuncios?\${filters}\` : '/api/anuncios';
                const response = await fetch(url);
                const data = await response.json();
                
                const container = document.getElementById('anunciosList');
                
                if (data.anuncios.length === 0) {
                    container.innerHTML = '<p style="text-align: center; padding: 40px; color: var(--text-secondary);">Nenhum anúncio encontrado.</p>';
                    return;
                }
                
                container.innerHTML = data.anuncios.map(anuncio => {
                    let badge = '';
                    if (anuncio.tipo === 'saida_inquilino') {
                        if (anuncio.validado_pelo_dono) {
                            badge = '<span class="anuncio-badge validado">✓ Validado</span>';
                        } else {
                            badge = '<span class="anuncio-badge saida">Saída de Inquilino</span>';
                        }
                    }
                    
                    return \`
                        <div class="anuncio-card" onclick="verDetalhes(\${anuncio.id})">
                            \${badge}
                            \${createGallery(anuncio)}
                            <div class="anuncio-content">
                                <div class="anuncio-title">\${anuncio.titulo}</div>
                                <div class="anuncio-price">
                                    <i class="fas fa-money-bill-wave"></i> 
                                    \${parseFloat(anuncio.preco).toFixed(2)} Kz/mês
                                </div>
                                <div class="anuncio-location">
                                    <i class="fas fa-map-marker-alt"></i> \${anuncio.localizacao}
                                </div>
                                \${anuncio.area || anuncio.quartos || anuncio.casas_banho ? \`
                                    <div class="anuncio-meta">
                                        \${anuncio.area ? \`<span><i class="fas fa-ruler-combined"></i> \${anuncio.area}m²</span>\` : ''}
                                        \${anuncio.quartos ? \`<span><i class="fas fa-bed"></i> \${anuncio.quartos}</span>\` : ''}
                                        \${anuncio.casas_banho ? \`<span><i class="fas fa-bath"></i> \${anuncio.casas_banho}</span>\` : ''}
                                    </div>
                                \` : ''}
                                <div class="anuncio-description">\${anuncio.descricao}</div>
                                <small><i class="fas fa-user"></i> Por: \${anuncio.autor_nome} | <i class="fas fa-eye"></i> \${anuncio.visualizacoes} visualizações</small>
                            </div>
                        </div>
                    \`;
                }).join('');
                
            } catch (error) {
                console.error('Erro ao carregar anúncios:', error);
            }
        }

        function closeModal() {
            document.getElementById('detalhesModal').classList.remove('active');
        }

        function pedirContacto(anuncioId) {
            alert('Funcionalidade de pedido de contacto em desenvolvimento. Entre em contacto com o anunciante por email.');
        }

        async function loadMeusAnuncios() {
            if (!currentUser) return;

            try {
                const response = await fetch('/api/meus-anuncios', {
                    headers: {
                        'Authorization': 'Bearer ' + localStorage.getItem('token')
                    }
                });
                const data = await response.json();
                
                const container = document.getElementById('meusAnunciosList');
                
                if (data.anuncios.length === 0) {
                    container.innerHTML = '<p style="text-align: center; padding: 40px;">Você ainda não criou nenhum anúncio.</p>';
                    return;
                }
                
                container.innerHTML = data.anuncios.map(anuncio => \`
                    <div class="anuncio-card">
                        \${createGallery(anuncio)}
                        <div class="anuncio-content">
                            <div class="anuncio-title">\${anuncio.titulo}</div>
                            <div class="anuncio-price"><i class="fas fa-money-bill-wave"></i> \${parseFloat(anuncio.preco).toFixed(2)} Kz/mês</div>
                            <div class="anuncio-location"><i class="fas fa-map-marker-alt"></i> \${anuncio.localizacao}</div>
                            <div class="anuncio-actions">
                                <button class="btn btn-small" onclick="verDetalhes(\${anuncio.id})">Ver</button>
                                <button class="btn btn-small btn-danger" onclick="deletarAnuncio(\${anuncio.id})">Deletar</button>
                            </div>
                        </div>
                    </div>
                \`).join('');
                
            } catch (error) {
                console.error('Erro ao carregar meus anúncios:', error);
            }
        }

        async function deletarAnuncio(id) {
            if (!confirm('Tem certeza que deseja deletar este anúncio?')) return;

            try {
                const response = await fetch(\`/api/anuncios/\${id}\`, {
                    method: 'DELETE',
                    headers: {
                        'Authorization': 'Bearer ' + localStorage.getItem('token')
                    }
                });

                if (response.ok) {
                    mostrarNotificacao('Anúncio deletado com sucesso!', 'success');
                    loadMeusAnuncios();
                } else {
                    mostrarNotificacao('Erro ao deletar anúncio', 'error');
                }
            } catch (error) {
                console.error('Erro ao deletar:', error);
                mostrarNotificacao('Erro ao deletar anúncio', 'error');
            }
        }

        async function deletarAnuncioComoAdmin(id) {
            if (!confirm('Tem certeza que deseja deletar este anúncio como administrador?')) return;

            try {
                const response = await fetch(\`/api/admin/anuncios/\${id}\`, {
                    method: 'DELETE',
                    headers: {
                        'Authorization': 'Bearer ' + localStorage.getItem('token')
                    }
                });

                if (response.ok) {
                    mostrarNotificacao('Anúncio deletado com sucesso como administrador!', 'success');
                    loadAnuncios();
                } else {
                    mostrarNotificacao('Erro ao deletar anúncio', 'error');
                }
            } catch (error) {
                console.error('Erro ao deletar:', error);
                mostrarNotificacao('Erro ao deletar anúncio', 'error');
            }
        }

        async function loadFavoritos() {
            if (!currentUser) {
                document.getElementById('favoritosList').innerHTML = '<p style="text-align: center; padding: 40px;">Faça login para ver seus favoritos.</p>';
                return;
            }

            try {
                const response = await fetch('/api/favoritos', {
                    headers: {
                        'Authorization': 'Bearer ' + localStorage.getItem('token')
                    }
                });
                const data = await response.json();
                
                const container = document.getElementById('favoritosList');
                
                if (data.anuncios.length === 0) {
                    container.innerHTML = '<p style="text-align: center; padding: 40px;">Você ainda não tem favoritos.</p>';
                    return;
                }
                
                container.innerHTML = data.anuncios.map(anuncio => \`
                    <div class="anuncio-card" onclick="verDetalhes(\${anuncio.id})">
                        \${createGallery(anuncio)}
                        <div class="anuncio-content">
                            <div class="anuncio-title">\${anuncio.titulo}</div>
                            <div class="anuncio-price"><i class="fas fa-money-bill-wave"></i> \${parseFloat(anuncio.preco).toFixed(2)} Kz/mês</div>
                            <div class="anuncio-location"><i class="fas fa-map-marker-alt"></i> \${anuncio.localizacao}</div>
                            <div class="anuncio-description">\${anuncio.descricao.substring(0, 100)}...</div>
                            <small><i class="fas fa-user"></i> Por: \${anuncio.autor_nome}</small>
                        </div>
                    </div>
                \`).join('');
            } catch (error) {
                console.error('Erro ao carregar favoritos:', error);
            }
        }

        function logout() {
            localStorage.removeItem('token');
            localStorage.removeItem('user');
            currentUser = null;
            updateUI();
            showSection('anuncios');
        }

        // Funções auxiliares
        function formatDate(dateString) {
            const date = new Date(dateString);
            return date.toLocaleDateString('pt-PT', {
                day: '2-digit',
                month: '2-digit',
                year: 'numeric',
                hour: '2-digit',
                minute: '2-digit'
            });
        }

        function escapeHtml(text) {
            const div = document.createElement('div');
            div.textContent = text;
            return div.innerHTML;
        }

        // Fechar modal admin ao clicar fora
        document.getElementById('adminDeleteModal').addEventListener('click', (e) => {
            if (e.target.id === 'adminDeleteModal') {
                fecharModalAdmin();
            }
        });

        // Inicialização
        checkAuth();
        loadAnuncios();
        
        // Adicionar menu mobile se for usuário
        if (currentUser) {
            adicionarMenuMobile();
        }

        console.log('✅ Sistema ARendar com PAINEL ADMIN AVANÇADO carregado!');
        console.log('✅ Correção aplicada: Rota /api/admin/users funcionando corretamente');
        console.log('✅ Funções corrigidas: atualizarTabelaUsuarios(), deletarUsuarioIndividual(), carregarPainelAdmin()');
        console.log('✅ PROTEÇÃO CONTRA AUTO-DELETE IMPLEMENTADA!');
    </script>
</body>
</html>
    `);
});

// ==========================================
// INICIAR SERVIDOR
// ==========================================
async function iniciarServidor() {
    try {
        await criarTabelas();

        server.listen(PORT, () => {
            console.log(`
╔══════════════════════════════════════════════════════════════════╗
║   🚀 SERVIDOR ARENDAR ULTIMATE ATIVO                            ║
╠══════════════════════════════════════════════════════════════════╣
║  Porta: ${PORT}                                                      ║
║  URL: http://localhost:${PORT}                                       ║
║  Total de linhas: ~4.400                                           ║
║                                                                    ║
║  ✅ TODAS AS EXTENSÕES INTEGRADAS                                 ║
║  ✅ Backend completo com PostgreSQL                               ║
║  ✅ Frontend com galeria modal melhorada                          ║
║  ✅ Sistema de favoritos completo                                 ║
║  ✅ Edição de anúncios aprimorada                                 ║
║  ✅ Painel administrativo COMPLETO                                ║
║  ✅ REMOVER USUÁRIO (funcionalidade admin)                       ║
║  ✅ REMOVER ANÚNCIO DO USUÁRIO (funcionalidade admin)            ║
║  ✅ Responsividade mobile                                         ║
║  ✅ Notificações toast                                            ║
║  ✅ Modo escuro/claro                                             ║
║  ✅ Sistema de busca e filtros                                   ║
║  ✅ WebSocket em tempo real                                       ║
║  ✅ Upload de imagens com Cloudinary                             ║
║  🔐 Segurança completa (JWT + bcrypt + Rate Limit)               ║
║                                                                    ║
║  ✅ CONFIGURAÇÃO CLOUDINARY IMPLEMENTADA                         ║
║  • Upload de imagens para Cloudinary                             ║
║  • Deleção automática de imagens                                 ║
║  • Configuração para deploy                                      ║
║                                                                    ║
║  ✅ CONEXÃO POSTGRESQL PARA DEPLOY                               ║
║  • SSL configurado                                               ║
║  • Variáveis de ambiente                                         ║
║  • Timeout ajustado                                              ║
║                                                                    ║
║  ✅✅✅ CORREÇÃO APLICADA: PAINEL ADMIN FUNCIONANDO ✅✅✅       ║
║  • Tabela de usuários agora aparece                              ║
║  • Botão de deletar individual por usuário                       ║
║  • Seleção múltipla funcionando                                  ║
║  • Sistema de busca em tempo real                                ║
║  • Tratamento de erros aprimorado                                ║
║                                                                    ║
║  🔒 PROTEÇÃO CONTRA AUTO-DELETE IMPLEMENTADA!                   ║
║  • Admin não pode deletar própria conta                          ║
║  • Checkbox do admin desabilitado                                ║
║  • Select All não marca admin                                    ║
║  • Validação em lote no frontend                                 ║
║  • Validação em lote no backend                                  ║
║  • Logs detalhados de proteção                                   ║
╚══════════════════════════════════════════════════════════════════╝
`);
        });
    } catch (error) {
        console.error('❌ Erro ao iniciar servidor:', error);
        process.exit(1);
    }
}

process.on('SIGTERM', async () => {
    console.log('SIGTERM recebido, encerrando servidor...');
    await pool.end();
    process.exit(0);
});

process.on('SIGINT', async () => {
    console.log('\n🛑 Encerrando servidor...');
    await pool.end();
    process.exit(0);
});

iniciarServidor();
