-- 最高速度を km/h から m/s に変えた（packages/domain の settings/settingItems.ts）。
-- km/h の値のまま承認待ち・変更待ちで残っている最高速度の申請は、新しい範囲（0.12〜0.50 m/s）では反映できない。
-- 残しておくと、反映は断られ続け、最高速度に新しい申請も出せなくなるので、取り下げ済みにする。
-- 新しい範囲に入る値の申請（m/s で出したもの）は、そのまま残す
UPDATE "setting_change_requests"
SET "status" = 'WITHDRAWN', "updated_at" = CURRENT_TIMESTAMP
WHERE "setting_key" = 'maxSpeed'
  AND "status" IN ('PENDING', 'APPROVED')
  AND CASE
        WHEN "requested_value" ~ '^[0-9]+(\.[0-9]+)?$' THEN "requested_value"::numeric NOT BETWEEN 0.12 AND 0.5
        ELSE TRUE
      END;
