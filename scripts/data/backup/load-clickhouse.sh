#!/usr/bin/env bash
# Loads every ClickHouse backup file in this directory into the running server.
#
# Lives here because compose mounts ./scripts/data/backup at /backup inside the
# clickhouse container, so this is the only path both the host scripts and the
# container can see. Run it as:
#
#   docker exec -e CH_USER=... -e CH_PASS=... clickhouse bash /backup/load-clickhouse.sh
#
# Both setup.ps1 and setup.sh call it, so the ingest logic exists once.
set -euo pipefail

CH="clickhouse-client --user $CH_USER --password $CH_PASS"
MV=mv_datasource_association_score_overall_association_score

# The MV was POPULATEd by migration 007 while both source tables were still
# empty, and it only fires on inserts into datasource_association_score. Drop it
# for the load and rebuild it at the end, when both sides have data.
$CH --query="DROP TABLE IF EXISTS $MV"

shopt -s nullglob
for f in /backup/clickhouse/*.native /backup/clickhouse/*.tsv /backup/clickhouse/*.tsv.gz; do
  table=$(basename "$f" | sed -E "s/\.(native|tsv|tsv\.gz)$//")

  if [ "$($CH --query="EXISTS TABLE \`$table\`")" != "1" ]; then
    # e.g. `genetics`: queried by the backend, but has no migration in the repo.
    # Take the schema straight from the dump instead of guessing it.
    # ponytail: inferred tables get ORDER BY tuple(); write a real migration if
    # one of them ever grows past a few hundred MB.
    cols=$(clickhouse-local --query="DESCRIBE TABLE file('$f', 'Native')" --format TSV \
           | awk -F'\t' '{ printf "%s%s %s", sep, $1, $2; sep=", " }')
    echo "  creating missing table $table ($cols)"
    $CH --query="CREATE TABLE \`$table\` ($cols) ENGINE = MergeTree ORDER BY tuple()"
  fi

  $CH --query="TRUNCATE TABLE \`$table\`"
  case "$f" in
    *.native)  $CH --query="INSERT INTO \`$table\` FORMAT Native" < "$f" ;;
    *.tsv.gz)  gunzip -c "$f" | $CH --query="INSERT INTO \`$table\` FORMAT TabSeparatedWithNames" ;;
    *.tsv)     $CH --query="INSERT INTO \`$table\` FORMAT TabSeparatedWithNames" < "$f" ;;
  esac
  echo "  loaded $table <- $(basename "$f") ($($CH --query="SELECT count() FROM \`$table\`") rows)"
done

echo "  rebuilding materialized view"
$CH --query="
CREATE MATERIALIZED VIEW $MV
ENGINE = MergeTree() ORDER BY (disease_id, gene_id) POPULATE AS
SELECT das.gene_id, das.gene_name, das.disease_id, das.datasource_id,
       das.score AS datasource_score, oas.score AS overall_score
FROM datasource_association_score das
JOIN overall_association_score oas
  ON das.gene_id = oas.gene_id AND das.disease_id = oas.disease_id"
echo "  loaded $MV ($($CH --query="SELECT count() FROM $MV") rows)"
