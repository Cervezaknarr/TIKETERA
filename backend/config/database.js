const { Sequelize } = require('sequelize');
require('dotenv').config();

// Los tests usan DATABASE_URL=sqlite::memory: para no depender de un Postgres
const isSqlite = (process.env.DATABASE_URL || '').startsWith('sqlite:');
// DB_SSL=false es para un Postgres local sin SSL. En producción se ignora: siempre va con SSL
const useSsl = process.env.DB_SSL !== 'false' || process.env.NODE_ENV === 'production';

// Archivo de una base SQLite ("sqlite:<ruta>" o "sqlite::memory:"). Se pasa como `storage` y no
// dentro de la URL: en Windows, Sequelize leía la "C" de "C:\..." como servidor y creaba la base
// en una carpeta "c/" relativa al directorio actual (cada proceso abría un archivo distinto)
const sqliteStorage = (url) => {
  const rest = url.slice('sqlite:'.length).replace(/^\/\/(?=\/|[a-zA-Z]:)/, '');
  return !rest || rest === ':memory:' ? ':memory:' : rest;
};

const options = {
  logging: false, // Establece en true para ver los logs SQL en la consola
  pool: {
    max: 5, // Máximo número de conexiones en el pool
    min: 0, // Mínimo número de conexiones en el pool
    acquire: 30000, // Tiempo máximo, en milisegundos, que el pool intentará obtener una conexión antes de lanzar un error
    idle: 10000 // Tiempo máximo, en milisegundos, que una conexión puede estar inactiva antes de ser liberada
  }
};

// Crear una nueva instancia de Sequelize
const sequelize = isSqlite
  ? new Sequelize({ ...options, dialect: 'sqlite', storage: sqliteStorage(process.env.DATABASE_URL), dialectOptions: {} })
  : new Sequelize(process.env.DATABASE_URL, {
    ...options,
    dialect: 'postgres',
    dialectOptions: !useSsl ? {} : {
      ssl: {
        require: process.env.NODE_ENV === 'production', // Habilitar SSL en producción
        rejectUnauthorized: false // Necesario para algunas plataformas de alojamiento
      }
    },
  });

// Función para verificar la conexión a la base de datos
const testConnection = async () => {
  try {
    await sequelize.authenticate();
    console.log('Conexión a la base de datos establecida correctamente.');
    return true;
  } catch (error) {
    console.error('Error al conectar con la base de datos:', error);
    return false;
  }
};

module.exports = {
  sequelize,
  testConnection
};
