package db

// RequestReceiptSchema replaces the cascading parent link. A reservation
// needs a live parent until settlement, then it keeps the original request
// number for its own 400-day lifetime. Account and model deletion may still
// clear their references after the shorter-lived request has gone.
const RequestReceiptSchema = `
CREATE TRIGGER charity_request_insert BEFORE INSERT ON charity_reservations
WHEN NOT EXISTS(SELECT 1 FROM logical_requests WHERE id=NEW.logical_request_id)
BEGIN SELECT RAISE(ABORT,'missing charity request'); END;
CREATE TRIGGER charity_request_link BEFORE UPDATE OF logical_request_id,state ON charity_reservations
WHEN NEW.logical_request_id<>OLD.logical_request_id OR (
 NEW.state IN ('reserved','dispatched') AND NOT EXISTS(SELECT 1 FROM logical_requests WHERE id=NEW.logical_request_id))
BEGIN SELECT RAISE(ABORT,'invalid charity request link'); END;
CREATE TRIGGER charity_request_delete BEFORE DELETE ON logical_requests
WHEN EXISTS(SELECT 1 FROM charity_reservations WHERE logical_request_id=OLD.id AND state IN ('reserved','dispatched'))
BEGIN SELECT RAISE(ABORT,'charity request is not settled'); END;
CREATE TRIGGER charity_request_rename BEFORE UPDATE OF id ON logical_requests
WHEN OLD.id<>NEW.id AND EXISTS(SELECT 1 FROM charity_reservations WHERE logical_request_id=OLD.id)
BEGIN SELECT RAISE(ABORT,'charity request identity is immutable'); END;
`
