#!/bin/sh
# Isolated database for automated tests; test reset helpers refuse any DB not ending in _test.
set -e
psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres -c 'CREATE DATABASE kramik_test'
