package fork

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"os"
	"path/filepath"
	"strings"

	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/common/hexutil"
	"github.com/ethereum/go-ethereum/crypto"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
	"tutela/backend/internal/rpcerr"
)

// requireAnvilNode is the check of ArmGuard: the node says it is Anvil and answers anvil_nodeInfo.
func requireAnvilNode(ctx context.Context, client *rpc.Client, cfg config.Config) error {
	if cfg.Mode != config.ModeFork {
		return errors.New("fork scripting runs only in fork mode")
	}
	if err := RequireAnvil(ctx, client); err != nil {
		return err
	}
	var info json.RawMessage
	if err := client.CallContext(ctx, &info, "anvil_nodeInfo"); err != nil || len(info) == 0 || string(info) == "null" {
		return errors.New("the node does not answer anvil_nodeInfo; refusing")
	}
	return nil
}

// GuardAddress reads one address getter of the guard (giver, taker) from the shared config's ABI.
func GuardAddress(ctx context.Context, client *rpc.Client, cfg config.Config, method string) (common.Address, error) {
	return guardAddress(ctx, client, cfg, method)
}

// SetRuleActive writes the rule's active flag into the guard's storage for a borrower, as a revoke would, with no
// signature and no event. Fork only: the same checks as ArmGuard.
func SetRuleActive(ctx context.Context, client *rpc.Client, cfg config.Config, borrower common.Address, active bool) error {
	if err := requireAnvilNode(ctx, client, cfg); err != nil {
		return err
	}
	base := new(big.Int).SetBytes(crypto.Keccak256(common.LeftPadBytes(borrower.Bytes(), 32), common.LeftPadBytes(big.NewInt(guardRulesSlot).Bytes(), 32)))
	slot := common.BigToHash(new(big.Int).Add(base, big.NewInt(3)))
	word := big.NewInt(0)
	if active {
		word = big.NewInt(1)
	}
	if err := client.CallContext(ctx, nil, "anvil_setStorageAt", cfg.Guard, slot, common.BigToHash(word)); err != nil {
		return fmt.Errorf("write rule flag: %w", rpcerr.Safe(err))
	}
	return nil
}

// SendAs sends one of the two borrower calls of the approvals (approveWithdraw, setUserPositionManager) from the
// impersonated borrower. Fork only.
func SendAs(ctx context.Context, client *rpc.Client, from, to common.Address, method string, args ...any) error {
	if err := RequireAnvil(ctx, client); err != nil {
		return err
	}
	if err := client.CallContext(ctx, nil, "anvil_impersonateAccount", from); err != nil {
		return fmt.Errorf("impersonate: %w", rpcerr.Safe(err))
	}
	if err := client.CallContext(ctx, nil, "anvil_setBalance", from, hexutil.EncodeBig(big.NewInt(1e18))); err != nil {
		return fmt.Errorf("fund: %w", rpcerr.Safe(err))
	}
	return send(ctx, client, from, to, armABI, method, args...)
}

// A keeper key made by the stage command lives only at <OS temp folder>/tutela-keeper-key-<random>/keeper.key. Both the
// maker and the remover check this exact shape, so the remover can delete nothing else.
const (
	keyDirPrefix = "tutela-keeper-key-"
	keyFileName  = "keeper.key"
)

// checkKeeperKeyPath accepts only the exact shape above, with the folder directly under the OS temp folder.
func checkKeeperKeyPath(path string) error {
	if filepath.Base(path) != keyFileName || !strings.HasPrefix(filepath.Base(filepath.Dir(path)), keyDirPrefix) {
		return errors.New("not a keeper key path: it must be <temp folder>/" + keyDirPrefix + "<random>/" + keyFileName)
	}
	return underTempDir(path)
}

// NewKeeperKey makes a fresh random key at path (mode 0400, refused if the file exists, exact shape only) and funds its
// account with anvil_setBalance. The key exists only in that file: no key is written in any source file. Fork only.
func NewKeeperKey(ctx context.Context, client *rpc.Client, cfg config.Config, path string) (common.Address, error) {
	if err := requireAnvilNode(ctx, client, cfg); err != nil {
		return common.Address{}, err
	}
	if err := checkKeeperKeyPath(path); err != nil {
		return common.Address{}, err
	}
	addr, err := WriteKeyFile(path)
	if err != nil {
		return common.Address{}, err
	}
	return addr, FundAccount(ctx, client, cfg, addr)
}

// FundAccount gives the account 10 ETH with anvil_setBalance. Fork only.
func FundAccount(ctx context.Context, client *rpc.Client, cfg config.Config, addr common.Address) error {
	if err := requireAnvilNode(ctx, client, cfg); err != nil {
		return err
	}
	if err := client.CallContext(ctx, nil, "anvil_setBalance", addr, hexutil.EncodeBig(new(big.Int).Mul(big.NewInt(10), big.NewInt(1e18)))); err != nil {
		return fmt.Errorf("fund the account: %w", rpcerr.Safe(err))
	}
	return nil
}

// WriteKeyFile writes a fresh random key to path with mode 0400 and returns its address. It refuses an existing file.
func WriteKeyFile(path string) (common.Address, error) {
	key, err := crypto.GenerateKey()
	if err != nil {
		return common.Address{}, err
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o400)
	if err != nil {
		return common.Address{}, errors.New("cannot create the key file (it must not exist)")
	}
	defer f.Close()
	if _, err := f.WriteString(common.Bytes2Hex(crypto.FromECDSA(key)) + "\n"); err != nil {
		return common.Address{}, errors.New("cannot write the key file")
	}
	return crypto.PubkeyToAddress(key.PublicKey), nil
}

// underTempDir refuses a key path outside the OS temp folder, so a key file never lands in the repository.
func underTempDir(path string) error {
	dir, err := filepath.EvalSymlinks(filepath.Dir(path))
	if err != nil {
		return errors.New("the key folder does not exist")
	}
	tmp, err := filepath.EvalSymlinks(os.TempDir())
	if err != nil {
		return errors.New("no temp folder")
	}
	if rel, err := filepath.Rel(tmp, dir); err != nil || rel == "." || strings.HasPrefix(rel, "..") {
		return errors.New("the key file must be in a folder under the OS temp folder")
	}
	return nil
}

// RemoveKeeperKey deletes one key file of the exact shape above, by Go code, and its folder only if the folder is then
// empty. Another file in the folder, or any other path, is never removed.
func RemoveKeeperKey(path string) error {
	if err := checkKeeperKeyPath(path); err != nil {
		return err
	}
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm() != 0o400 {
		return errors.New("not a keeper key file (a regular file with mode 0400)")
	}
	if err := os.Remove(path); err != nil {
		return errors.New("cannot remove the key file")
	}
	_ = os.Remove(filepath.Dir(path)) // fails, and keeps the folder, if anything else is in it
	return nil
}

// InstallStandIn puts the fork-only stand-in token at the NVDAc address (the real stock token cannot run on Anvil), so
// the stock can be minted for pool moves before any loan is staged. Anvil only.
func InstallStandIn(ctx context.Context, client *rpc.Client, root string, cfg config.Config) error {
	if err := requireAnvilNode(ctx, client, cfg); err != nil {
		return err
	}
	code, err := standInCode(root)
	if err != nil {
		return err
	}
	if err := client.CallContext(ctx, nil, "anvil_setCode", nvdac, hexutil.Bytes(code)); err != nil {
		return fmt.Errorf("set stand-in token code: %w", rpcerr.Safe(err))
	}
	return nil
}
