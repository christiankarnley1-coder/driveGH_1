SELECT
    i.id AS inquiry_id,
    i.buyer_id,
    i.buyer_name AS saved_buyer_name,
    i.buyer_phone AS saved_buyer_phone,
    b.name AS buyer_table_name,
    b.phone AS buyer_table_phone,
    i.message
FROM inquiries i
LEFT JOIN buyers b ON b.id = i.buyer_id
ORDER BY i.id DESC
LIMIT 5;
