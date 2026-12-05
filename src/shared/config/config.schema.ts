import {Schema} from 'convict';
import {AppConfig} from './config.interface.js';

export const configSchema: Schema<AppConfig> = {
  PORT: {
    doc: 'Порт приложения',
    format: 'port',
    default: null,
    env: 'PORT'
  },
  DB_HOST: {
    doc: 'IP-адрес сервера базы данных',
    format: 'ipaddress',
    default: null,
    env: 'DB_HOST'
  },
  DB_URI: {
    doc: 'Строка подключения к MongoDB (необязательно)',
    format: String,
    default: '',
    env: 'DB_URI',
    sensitive: true
  },
  UPLOAD_DIRECTORY: {
    doc: 'Каталог пользовательских файлов',
    format: (value: unknown) => {
      if (typeof value !== 'string' || value.trim().length === 0) {
        throw new Error('Укажите непустой путь к каталогу');
      }
    },
    default: 'uploads',
    env: 'UPLOAD_DIRECTORY'
  },
  JWT_SECRET: {
    doc: 'Секрет подписи JWT (не менее 32 символов)',
    format: (value: unknown) => {
      if (typeof value !== 'string' || value.trim().length < 32) {
        throw new Error('Укажите секрет JWT длиной не менее 32 символов');
      }
    },
    default: null,
    env: 'JWT_SECRET',
    sensitive: true
  },
  SALT: {
    doc: 'Соль для паролей',
    format: (value: unknown) => {
      if (typeof value !== 'string' || value.trim().length === 0) {
        throw new Error('Укажите непустую строку');
      }
    },
    default: null,
    env: 'SALT',
    sensitive: true
  }
};
