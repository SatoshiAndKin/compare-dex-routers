// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

contract Ledger {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    function decimals() external pure returns (uint8) {
        return 6;
    }

    function mint(address recipient, uint256 amount) public {
        balanceOf[recipient] += amount;
        emit Transfer(address(0), recipient, amount);
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        _transfer(msg.sender, to, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        if (allowance[from][msg.sender] != type(uint256).max) allowance[from][msg.sender] -= amount;
        _transfer(from, to, amount);
        return true;
    }

    function _transfer(address from, address to, uint256 amount) private {
        require(amount != 0);
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        emit Transfer(from, to, amount);
    }
}

contract OverfillVault is Ledger {
    function deposit(uint256 amount, address recipient) external returns (uint256 output) {
        require(Ledger(0x1111111111111111111111111111111111111111).transferFrom(msg.sender, address(this), amount));
        output = amount + amount / 10;
        mint(recipient, output);
    }

    function previewDeposit(uint256 amount) external pure returns (uint256) {
        return amount;
    }
}

contract ProportionalVault is Ledger {
    function deposit(uint256 amount, address recipient) public virtual returns (uint256 output) {
        require(Ledger(0x2222222222222222222222222222222222222222).transferFrom(msg.sender, address(this), amount));
        mint(recipient, amount);
        return amount;
    }

    function previewDeposit(uint256 amount) external pure returns (uint256) {
        return amount;
    }
}

contract CappedVenue is ProportionalVault {
    function deposit(uint256 amount, address recipient) public override returns (uint256) {
        require(amount <= 100_000, "venue limit");
        return super.deposit(amount, recipient);
    }
}

contract CurveRouter {
    function swapExactTokensForTokens(
        uint256 amount,
        uint256 minimum,
        address[] calldata path,
        address recipient,
        uint256
    ) external returns (uint256[] memory amounts) {
        require(Ledger(path[0]).transferFrom(msg.sender, address(this), amount));
        uint256 effectiveInput = amount * 997;
        uint256 output = effectiveInput * 2_000_000 / (1_000_000 * 1000 + effectiveInput);
        require(output >= minimum);
        Ledger(path[1]).mint(recipient, output);
        amounts = new uint256[](2);
        amounts[0] = amount;
        amounts[1] = output;
    }
}

contract BalanceProbe {
    function getEthBalance(address owner) external view returns (uint256) {
        return owner.balance;
    }
}
