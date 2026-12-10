-- A package paid in parts now gives all its rides from the first payment. Packages already part-paid and still in use get the rest.
-- Part-paid means its invoice is still open. The same event is written once, so running this again changes nothing.
INSERT INTO package_ledger (rider_package_id, delta, reason, ref_key, note)
SELECT x.id, x.classes - x.unlocked, 'purchase', 'purchase:all-rides', 'The rest of the rides of a part-paid package'
  FROM (SELECT rp.id, pt.classes,
               coalesce((SELECT sum(l.delta) FROM package_ledger l WHERE l.rider_package_id = rp.id AND l.reason = 'purchase'), 0)::int AS unlocked
          FROM rider_packages rp JOIN package_types pt ON pt.id = rp.package_type_id
         WHERE rp.status IN ('active', 'frozen') AND (rp.valid_until IS NULL OR rp.valid_until > now())
           AND EXISTS (SELECT 1 FROM invoices i WHERE i.rider_package_id = rp.id AND i.status = 'issued')) x
 WHERE x.classes > x.unlocked
ON CONFLICT (rider_package_id, ref_key) DO NOTHING;
