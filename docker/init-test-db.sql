SELECT 'CREATE DATABASE solektra_test'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'solektra_test')\gexec
