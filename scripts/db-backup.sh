#!/bin/sh
# Veritabanı yedeği (docker-compose.prod.yml → db-backup).
#   sh /db-backup.sh        sürekli çalışır: her gece 00:00-00:59 UTC (TR 03:00) bir yedek
#   sh /db-backup.sh once   hemen bir yedek alır
# Geri yükleme: docker exec -i erhan-flowers-postgres-prod pg_restore -U erhanflowers -d <boş veritabanı> < erp-….dump
DIR="${BACKUP_DIR:-/backups}"
umask 077
mkdir -p "$DIR"

backup() {
  file="$DIR/erp-$(date -u +%Y%m%d-%H%M).dump"
  # Yarım kalan dosya yedek sayılmasın: önce .tmp, içi okunabiliyorsa asıl ad
  if pg_dump -Fc -f "$file.tmp" && pg_restore -l "$file.tmp" > /dev/null; then
    mv "$file.tmp" "$file"
    echo "Yedek alındı: $file ($(du -h "$file" | cut -f1))"
    # Eskileri sadece yeni yedek başarılıysa sil: 14 gün; ayın 1'i 190 gün
    find "$DIR" -name 'erp-*.dump' ! -name 'erp-??????01-*.dump' -mtime +14 -exec rm -f {} +
    find "$DIR" -name 'erp-??????01-*.dump' -mtime +190 -exec rm -f {} +
  else
    rm -f "$file.tmp"
    echo "HATA: yedek alınamadı" >&2
    return 1
  fi
}

[ "$1" = once ] && { backup; exit $?; }

while :; do
  sleep "${BACKUP_CHECK_SECONDS:-600}"
  today=$(ls "$DIR"/erp-"$(date -u +%Y%m%d)"-*.dump 2>/dev/null)
  recent=$(find "$DIR" -name 'erp-*.dump' -mmin -1560 | head -1)
  # Gece saatinde bugünün yedeği yoksa ya da son 26 saatte hiç yedek yoksa (ilk kurulum / sunucu gece kapalıydı)
  if { [ "$(date -u +%H)" = 00 ] && [ -z "$today" ]; } || [ -z "$recent" ]; then backup; fi
done
