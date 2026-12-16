// Command nextjshx-beads-reader prints every value that `npm run beads:push`
// publishes from the Beads Dolt database, one distinct line per value, for
// scripts/security/run-beads-gitleaks.sh to give to Gitleaks (nxhx-s8y.1.22).
//
// Build. scripts/ci/install-beads.sh builds this file only inside the
// checksum-verified source tree of the pinned Beads commit, next to bd. It
// imports nothing that Beads does not already import, so the go.mod and go.sum
// of that commit pin every dependency, and the build fetches no new module.
// The build stamps the SHA-256 of this file into the binary, and the scan
// refuses a binary whose stamp differs from the file in the checkout.
//
// What it reads. bd dolt push publishes every commit reachable from the HEAD
// of the Dolt branch main. Given one commit C, the reader reads:
//   - every commit reachable from C (the dolt_log system table): hash,
//     parents, committer, author, dates, signature, and message; and
//   - every table change in each of those commits (the unscoped dolt_diff
//     system table, which compares a commit with its first parent), and for
//     each change, the changed rows with their values before and after (the
//     dolt_diff table function, with the schema that each side had).
//
// A row value that a commit holds is either in a root commit, which holds no
// table, or on the "after" side of the change that put it there: follow the
// first parents back to the commit where the value first appears. So the
// reader sees every table, system tables such as dolt_ignore included, at
// every commit, and every value that a later commit changed or deleted.
//
// It fails closed. Any read error, a root commit that holds data, a commit
// that changed the database but has no dolt_diff entry, or a data change
// without a changed row ends the run with exit status 1. It never reports a
// table that it could not read as a table without rows.
//
// It never writes Beads data. The embedded Dolt driver opens the database as
// `bd --readonly` does. Every statement is a fixed SELECT, or a USE of a
// revision database, which Dolt keeps read-only, and the reads of rows run in
// a READ ONLY transaction. DOLT_METRICS_DISABLED must be set: without it, the
// driver writes a metrics timestamp file into the database folder and sends a
// usage event.
package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/cenkalti/backoff/v4"
	embedded "github.com/dolthub/driver/v2"
)

// Set by scripts/ci/install-beads.sh: the SHA-256 of this file.
var sourceSHA256 = "unset"

// The root value hash of a Dolt commit that holds no table. Dolt writes the
// first commit of a database with an empty root (doltdb.WriteEmptyRepo), and
// that is the only kind of commit without a parent.
const emptyRootHash = "vt5n73lho7q40t91ucetlr9qv4eqhasl"

var (
	commitPattern     = regexp.MustCompile(`^[0-9a-v]{32}$`)
	identifierPattern = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)
)

func usage() {
	fmt.Fprintln(os.Stderr, "usage: nextjshx-beads-reader version")
	fmt.Fprintln(os.Stderr, "       nextjshx-beads-reader scan --data-dir DIR --database NAME --commit HASH")
	os.Exit(2)
}

func main() {
	if len(os.Args) == 2 && os.Args[1] == "version" {
		fmt.Printf("nextjshx-beads-reader source-sha256 %s\n", sourceSHA256)
		return
	}
	if len(os.Args) < 2 || os.Args[1] != "scan" {
		usage()
	}
	flags := flag.NewFlagSet("scan", flag.ContinueOnError)
	dataDir := flags.String("data-dir", "", "the embeddeddolt folder of the Beads directory")
	database := flags.String("database", "", "the Dolt database name")
	commit := flags.String("commit", "", "the Dolt commit to read")
	if err := flags.Parse(os.Args[2:]); err != nil || flags.NArg() != 0 {
		usage()
	}
	if err := scan(context.Background(), *dataDir, *database, *commit, os.Stdout, os.Stderr); err != nil {
		fmt.Fprintf(os.Stderr, "[beads-reader] ERROR: %v\n", err)
		os.Exit(1)
	}
}

type change struct {
	commit, table string
	dataChange    bool
}

type reader struct {
	conn     *sql.Conn
	database string
	out      *bufio.Writer
	seen     map[[sha256.Size]byte]struct{}
	line     []byte
	quoted   bytes.Buffer
	encoder  *json.Encoder
	lines    int
}

func scan(ctx context.Context, dataDir, database, commit string, stdout, stderr io.Writer) (err error) {
	if _, ok := os.LookupEnv("DOLT_METRICS_DISABLED"); !ok {
		return errors.New("DOLT_METRICS_DISABLED is not set; without it the embedded Dolt driver writes a metrics file into the database folder and sends a usage event")
	}
	if !filepath.IsAbs(dataDir) {
		return fmt.Errorf("--data-dir must be an absolute path, got %q", dataDir)
	}
	if !identifierPattern.MatchString(database) {
		return fmt.Errorf("--database must be a plain identifier, got %q", database)
	}
	if !commitPattern.MatchString(commit) {
		return fmt.Errorf("--commit must be a Dolt commit hash, got %q", commit)
	}
	if info, statErr := os.Stat(filepath.Join(dataDir, database, ".dolt")); statErr != nil || !info.IsDir() {
		return fmt.Errorf("no Dolt database %s in %s", database, dataDir)
	}

	conn, closeAll, err := open(ctx, dataDir, database)
	if err != nil {
		return fmt.Errorf("open the Dolt database: %w", err)
	}
	defer func() { err = errors.Join(err, closeAll()) }()

	r := &reader{
		conn:     conn,
		database: database,
		out:      bufio.NewWriterSize(stdout, 1<<20),
		seen:     make(map[[sha256.Size]byte]struct{}),
	}
	r.encoder = json.NewEncoder(&r.quoted)
	r.encoder.SetEscapeHTML(false)

	// 1. Every commit reachable from the commit, with its message.
	firstParent, err := r.readLog(ctx, commit)
	if err != nil {
		return err
	}
	if _, ok := firstParent[commit]; !ok {
		return fmt.Errorf("dolt_log of %s does not list that commit", commit)
	}

	// 2. Every table change in those commits.
	changes, changed, err := r.readChanges(ctx, commit, firstParent)
	if err != nil {
		return err
	}

	// 3. A root commit must hold no table, and a commit without a dolt_diff
	// entry must hold the same data as its first parent; otherwise dolt_diff
	// missed data, and the scan would miss it too.
	for hash, parent := range firstParent {
		if changed[hash] {
			continue
		}
		root, hashErr := r.rootHash(ctx, hash)
		if hashErr != nil {
			return hashErr
		}
		if parent == "" {
			if root != emptyRootHash {
				return fmt.Errorf("root commit %s holds data (root %s), which the reader does not read", hash, root)
			}
			continue
		}
		parentRoot, hashErr := r.rootHash(ctx, parent)
		if hashErr != nil {
			return hashErr
		}
		if root != parentRoot {
			return fmt.Errorf("commit %s changed the database, but dolt_diff lists no table change for it", hash)
		}
	}

	// 4. The changed rows of every table change, before and after.
	if _, err := conn.ExecContext(ctx, "START TRANSACTION READ ONLY"); err != nil {
		return fmt.Errorf("start a read-only transaction: %w", err)
	}
	rows := 0
	for _, c := range changes {
		query := fmt.Sprintf("SELECT * FROM dolt_diff(%s, %s, %s)",
			quoteString(firstParent[c.commit]), quoteString(c.commit), quoteString(c.table))
		n, readErr := r.emit(ctx, c.table, query, true)
		if readErr != nil {
			return fmt.Errorf("read the changes of table %s in commit %s: %w", c.table, c.commit, readErr)
		}
		if c.dataChange && n == 0 {
			return fmt.Errorf("dolt_diff says commit %s changed the data of table %s, but returned no changed row", c.commit, c.table)
		}
		rows += n
	}
	if _, err := conn.ExecContext(ctx, "ROLLBACK"); err != nil {
		return fmt.Errorf("end the read-only transaction: %w", err)
	}
	if err := r.out.Flush(); err != nil {
		return fmt.Errorf("write the output: %w", err)
	}
	fmt.Fprintf(stderr, "[beads-reader] read %d commits and %d table changes (%d changed rows) reachable from %s: %d distinct lines\n",
		len(firstParent), len(changes), rows, commit, r.lines)
	return nil
}

// open opens one connection to the embedded database, as bd does, and waits
// up to two minutes while another bd process holds the database.
func open(ctx context.Context, dataDir, database string) (*sql.Conn, func() error, error) {
	params := url.Values{}
	params.Set(embedded.CommitNameParam, "nextjshx-beads-reader")
	params.Set(embedded.CommitEmailParam, "nextjshx-beads-reader@localhost")
	params.Set(embedded.DatabaseParam, database)
	cfg, err := embedded.ParseDSN("file://" + filepath.ToSlash(dataDir) + "?" + params.Encode())
	if err != nil {
		return nil, nil, err
	}
	wait := backoff.NewExponentialBackOff()
	wait.MaxInterval = 5 * time.Second
	wait.MaxElapsedTime = 2 * time.Minute
	cfg.BackOff = wait
	connector, err := embedded.NewConnector(cfg)
	if err != nil {
		return nil, nil, err
	}
	db := sql.OpenDB(connector)
	db.SetMaxOpenConns(1)
	closeAll := func() error {
		dbErr := db.Close()
		connectorErr := connector.Close()
		// Closing the connector cancels its own background context.
		if errors.Is(connectorErr, context.Canceled) {
			connectorErr = nil
		}
		return errors.Join(dbErr, connectorErr)
	}
	conn, err := db.Conn(ctx)
	if err != nil {
		return nil, nil, errors.Join(err, closeAll())
	}
	return conn, func() error { return errors.Join(conn.Close(), closeAll()) }, nil
}

// readLog prints every commit reachable from commit and returns the first
// parent of each ("" for a root commit).
func (r *reader) readLog(ctx context.Context, commit string) (map[string]string, error) {
	rows, err := r.conn.QueryContext(ctx, "SELECT * FROM "+r.revision(commit)+".dolt_log")
	if err != nil {
		return nil, fmt.Errorf("read dolt_log: %w", err)
	}
	defer rows.Close()
	columns, err := rows.Columns()
	if err != nil {
		return nil, fmt.Errorf("read dolt_log: %w", err)
	}
	hashAt, parentsAt := indexOf(columns, "commit_hash"), indexOf(columns, "parents")
	if hashAt < 0 || parentsAt < 0 {
		return nil, fmt.Errorf("dolt_log has no commit_hash or parents column: %v", columns)
	}
	firstParent := make(map[string]string)
	err = r.emitRows(rows, "dolt_log", columns, false, func(values []sql.RawBytes) error {
		hash := string(values[hashAt])
		parents := strings.FieldsFunc(string(values[parentsAt]), func(c rune) bool { return c == ',' || c == ' ' })
		if !commitPattern.MatchString(hash) {
			return fmt.Errorf("dolt_log returned an unexpected commit hash %q", hash)
		}
		firstParent[hash] = ""
		if len(parents) > 0 {
			if !commitPattern.MatchString(parents[0]) {
				return fmt.Errorf("dolt_log returned an unexpected parent %q of %s", parents[0], hash)
			}
			firstParent[hash] = parents[0]
		}
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("read dolt_log: %w", err)
	}
	return firstParent, nil
}

// readChanges returns every table change of the commits reachable from commit.
func (r *reader) readChanges(ctx context.Context, commit string, firstParent map[string]string) ([]change, map[string]bool, error) {
	rows, err := r.conn.QueryContext(ctx,
		"SELECT commit_hash, table_name, data_change FROM "+r.revision(commit)+".dolt_diff")
	if err != nil {
		return nil, nil, fmt.Errorf("read dolt_diff: %w", err)
	}
	defer rows.Close()
	var changes []change
	changed := make(map[string]bool)
	for rows.Next() {
		var c change
		if err := rows.Scan(&c.commit, &c.table, &c.dataChange); err != nil {
			return nil, nil, fmt.Errorf("read dolt_diff: %w", err)
		}
		if parent, ok := firstParent[c.commit]; !ok || parent == "" {
			return nil, nil, fmt.Errorf("dolt_diff lists commit %s, which is not a commit with a parent in dolt_log", c.commit)
		}
		changes = append(changes, c)
		changed[c.commit] = true
	}
	if err := rows.Err(); err != nil {
		return nil, nil, fmt.Errorf("read dolt_diff: %w", err)
	}
	return changes, changed, rows.Close()
}

// rootHash returns the hash of the data that commit holds.
func (r *reader) rootHash(ctx context.Context, commit string) (string, error) {
	if _, err := r.conn.ExecContext(ctx, "USE "+r.revision(commit)); err != nil {
		return "", fmt.Errorf("open commit %s: %w", commit, err)
	}
	var hash string
	hashErr := r.conn.QueryRowContext(ctx, "SELECT DOLT_HASHOF_DB('HEAD')").Scan(&hash)
	_, useErr := r.conn.ExecContext(ctx, "USE "+quoteIdent(r.database))
	if err := errors.Join(hashErr, useErr); err != nil {
		return "", fmt.Errorf("read the data hash of commit %s: %w", commit, err)
	}
	return hash, nil
}

// emit prints every row of query and returns the number of rows.
func (r *reader) emit(ctx context.Context, table, query string, diff bool) (int, error) {
	rows, err := r.conn.QueryContext(ctx, query)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	columns, err := rows.Columns()
	if err != nil {
		return 0, err
	}
	count := 0
	err = r.emitRows(rows, table, columns, diff, func([]sql.RawBytes) error {
		count++
		return nil
	})
	return count, err
}

// emitRows prints each value of each row as `"<table>.<column>": <value>`,
// once per distinct line, and calls each with the row's values. In a diff,
// the to_ and from_ prefixes are dropped, so a value that did not change
// prints the same line before and after.
func (r *reader) emitRows(rows *sql.Rows, table string, columns []string, diff bool, each func([]sql.RawBytes) error) error {
	types, err := rows.ColumnTypes()
	if err != nil {
		return err
	}
	keys := make([][]byte, len(columns))
	isJSON := make([]bool, len(columns))
	for i, column := range columns {
		if diff {
			if rest, ok := strings.CutPrefix(column, "to_"); ok {
				column = rest
			} else if rest, ok := strings.CutPrefix(column, "from_"); ok {
				column = rest
			}
		}
		key, err := r.quote([]byte(table + "." + column))
		if err != nil {
			return err
		}
		keys[i] = append(key, ": "...)
		isJSON[i] = strings.EqualFold(types[i].DatabaseTypeName(), "json")
	}
	values := make([]sql.RawBytes, len(columns))
	targets := make([]any, len(columns))
	for i := range values {
		targets[i] = &values[i]
	}
	for rows.Next() {
		if err := rows.Scan(targets...); err != nil {
			return err
		}
		for i := range columns {
			if err := r.writeValue(keys[i], values[i], isJSON[i]); err != nil {
				return err
			}
		}
		if err := each(values); err != nil {
			return err
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	return rows.Close()
}

// writeValue prints one key and value as a line, unless the same line was
// already printed. A JSON value stays JSON, so its keys read as keys.
func (r *reader) writeValue(key []byte, value sql.RawBytes, isJSON bool) error {
	r.line = append(r.line[:0], key...)
	switch {
	case value == nil:
		r.line = append(r.line, "null"...)
	case isJSON && json.Valid(value):
		var compact bytes.Buffer
		if err := json.Compact(&compact, value); err != nil {
			return err
		}
		r.line = append(r.line, compact.Bytes()...)
	default:
		quoted, err := r.quote(value)
		if err != nil {
			return err
		}
		r.line = append(r.line, quoted...)
	}
	digest := sha256.Sum256(r.line)
	if _, ok := r.seen[digest]; ok {
		return nil
	}
	r.seen[digest] = struct{}{}
	r.lines++
	r.line = append(r.line, '\n')
	_, err := r.out.Write(r.line)
	return err
}

// quote returns text as a JSON string. Newlines become \n, so each value
// stays on one line; <, >, and & stay as they are.
func (r *reader) quote(text []byte) ([]byte, error) {
	r.quoted.Reset()
	if err := r.encoder.Encode(string(text)); err != nil {
		return nil, err
	}
	return bytes.Clone(bytes.TrimSuffix(r.quoted.Bytes(), []byte("\n"))), nil
}

// revision names the read-only revision database of commit.
func (r *reader) revision(commit string) string {
	return quoteIdent(r.database + "/" + commit)
}

func indexOf(columns []string, name string) int {
	for i, column := range columns {
		if column == name {
			return i
		}
	}
	return -1
}

func quoteIdent(name string) string {
	return "`" + strings.ReplaceAll(name, "`", "``") + "`"
}

func quoteString(text string) string {
	return "'" + strings.ReplaceAll(strings.ReplaceAll(text, `\`, `\\`), "'", "''") + "'"
}
