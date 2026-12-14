// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

contract BlockLedgerAnchor {
    struct Anchor {
        uint64 index;
        bytes32 previousAppHash;
        uint32 transactionCount;
        address anchoredBy;
        uint64 anchoredAt;
    }

    uint64 public anchorCount;
    bytes32 public lastAppHash;

    mapping(bytes32 appHash => Anchor) private anchors;

    event BlockAnchored(
        uint64 indexed index,
        bytes32 indexed appHash,
        bytes32 previousAppHash,
        uint32 transactionCount,
        address indexed anchoredBy
    );

    function anchorBlock(
        bytes32 appHash,
        bytes32 previousAppHash,
        uint32 transactionCount
    ) external {
        require(appHash != bytes32(0), "Empty app hash");
        require(appHash != lastAppHash, "Already the latest hash");
        require(previousAppHash == lastAppHash, "Previous hash mismatch");
        require(transactionCount > 0, "Empty block");
        require(anchors[appHash].anchoredAt == 0, "Hash already anchored");

        uint64 index = ++anchorCount;
        anchors[appHash] = Anchor({
            index: index,
            previousAppHash: previousAppHash,
            transactionCount: transactionCount,
            anchoredBy: msg.sender,
            anchoredAt: uint64(block.timestamp)
        });
        lastAppHash = appHash;

        emit BlockAnchored(
            index,
            appHash,
            previousAppHash,
            transactionCount,
            msg.sender
        );
    }

    function getAnchor(bytes32 appHash)
        external
        view
        returns (
            bool anchored,
            uint64 index,
            bytes32 previousAppHash,
            uint32 transactionCount,
            address anchoredBy,
            uint64 anchoredAt
        )
    {
        Anchor memory anchor = anchors[appHash];
        anchored = anchor.anchoredAt != 0;
        return (
            anchored,
            anchor.index,
            anchor.previousAppHash,
            anchor.transactionCount,
            anchor.anchoredBy,
            anchor.anchoredAt
        );
    }
}
