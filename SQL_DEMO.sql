-- SQLite: open data/gymwear.sqlite3 after starting the site.
SELECT id,name,email,role FROM users;
SELECT id,name,color,price FROM products;
SELECT i.product_id,p.name,p.color,i.size,i.qty FROM inventory i JOIN products p ON p.id=i.product_id;
SELECT * FROM orders;
SELECT * FROM order_items;
SELECT * FROM return_requests;
SELECT * FROM reviews;
-- Current stock of product 0, size M:
SELECT qty FROM inventory WHERE product_id=0 AND size='M';
-- The checkout executes this parameterized update inside a transaction:
-- UPDATE inventory SET qty=qty-? WHERE product_id=? AND size=? AND qty>=?;
-- Approved return executes:
-- UPDATE inventory SET qty=qty+? WHERE product_id=? AND size=?;
