-- Classes are described where they are made (their kind, level, length, places and price), so there is no longer a catalogue of class types.
-- Classes already scheduled keep everything they had: title, kind, level, price and places. They only lose the link to the type they came from.
ALTER TABLE occurrences DROP COLUMN class_type_id;
DROP TABLE class_types;
