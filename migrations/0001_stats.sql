-- Hourly aggregates of the Breeder's statistics (TASK-70.9). Nothing per visitor: no IP, no User-Agent,
-- no visitor id, no full URL; the finest time is the UTC hour.
CREATE TABLE stats (
  hour       TEXT    NOT NULL,              -- UTC "YYYY-MM-DDTHH"
  population TEXT    NOT NULL,
  species    TEXT    NOT NULL,              -- "control" when no species was assigned
  genotype   TEXT    NOT NULL DEFAULT '',   -- the species' unsigned dna at that moment: "gene=allele;…"
  metric     TEXT    NOT NULL,              -- view, gene:<name>, click:<goal>, scroll:<pct>, time:<sec>
  dim        TEXT    NOT NULL DEFAULT '',   -- '' = total; country, device, source, utm, lang, path
  value      TEXT    NOT NULL DEFAULT '',
  n          INTEGER NOT NULL,
  PRIMARY KEY (population, hour, species, genotype, metric, dim, value)
) WITHOUT ROWID;
