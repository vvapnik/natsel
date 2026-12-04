-- TASK-70.20: the first POC population `default` is now the built-in population `all`.
INSERT INTO stats (hour, population, species, genotype, metric, dim, value, n)
  SELECT hour, 'all', species, genotype, metric, dim, value, n FROM stats WHERE population = 'default'
  ON CONFLICT (population, hour, species, genotype, metric, dim, value) DO UPDATE SET n = n + excluded.n;
DELETE FROM stats WHERE population = 'default';
