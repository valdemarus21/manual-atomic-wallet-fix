// script to recover funds from a disfunctional TON wallet client
// based on an example from https://github.com/toncenter/tonweb/blob/master/src/contract/wallet/README.md

const tonweb = require("tonweb")
const tonMnemonic = require("tonweb-mnemonic")
const yargs = require('yargs/yargs');
const { hideBin } = require('yargs/helpers');
const { JettonMinter, JettonWallet } = tonweb.token.jetton;

const TON_API_DELAY = 1000;

// Official USDT (Tether) JETTON master contract on TON
// https://docs.ton.org/v3/documentation/dapps/assets/usdt/
const USDT_MASTER_ADDRESS = 'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs';

// USDT uses 6 decimals (1 USDT = 1_000_000 units)
const USDT_DECIMALS = 6;

function sleep(time) {
    return new Promise((resolve) => setTimeout(resolve, time));
}

function getArgs() {

    // Use yargs to parse command-line arguments
    const argv = yargs(hideBin(process.argv))
        .env("TON")
        .option('sourceAddress', {
            alias: 'src',
            describe: 'Your source TON wallet address',
            type: 'string',
            demandOption: true,
        })
        .option('privateKey', {
            alias: 'privatekey',
            describe: 'Your private key (128 hex characters). Can be provided with an environment variable TON_PRIVATEKEY instead',
            type: 'string',
            // demandOption: true,
        })
        .option('mnemonic', {
            describe: 'Your recovery mnemonic phrase (normally 12 or 24 words). Can be provided with an environment variable TON_MNEMONIC instead',
            type: 'string',
            // demandOption: true,
        })
        .option('destinationAddress', {
            alias: 'dst',
            describe: 'Destination TON address to move funds to',
            type: 'string',
            demandOption: true,
        })
        .option('amount', {
            alias: 'amt',
            describe: 'Amount to send. For TON: e.g. 0.01. For USDT: e.g. 10',
            type: 'string',
            default: '0.01',
        })
        .option('token', {
            alias: 't',
            describe: 'Token type: TON (native) or USDT (JETTON)',
            type: 'string',
            choices: ['TON', 'USDT'],
            default: 'TON',
        })
        .option('forwardAmount', {
            alias: 'forward',
            describe: 'TON amount for gas when sending USDT (forwarded to destination)',
            type: 'string',
            default: '0.02',
        })
        .option('dry-run', {
            alias: 'dry',
            describe: 'do not send a transaction',
            type: 'bool',
            default: false,
        })
        .help()
        .alias('help', 'h')
        .argv;
    return argv
}


async function getValidSeqno(wallet, maxRetries = 10, interval = 300) {
    let retries = 0;
    while (retries < maxRetries) {
        const seqno = await wallet.methods.seqno().call();
        if (seqno !== null) {
            return seqno; // Return the valid seqno
        }
        // Wait for the interval before retrying
        await sleep(interval);
        retries++;
        console.log("retrying to get seqno with attempt", retries);
    }
    return 0;
}


function arrayToHexString(byteArray) {
    return Array.from(byteArray, function (byte) {
        return ('0' + (byte & 0xFF).toString(16)).slice(-2);
    }).join('')
}

// Convert USDT amount (human-readable) to jetton units (6 decimals)
function toUSDTUnits(amountStr, utils) {
    const BN = utils.BN;
    const amount = parseFloat(amountStr);
    if (isNaN(amount) || amount <= 0) throw new Error('Invalid USDT amount');
    return new BN(Math.floor(amount * Math.pow(10, USDT_DECIMALS)).toString());
}


async function recoverTon() {
    const argv = getArgs()
    console.log("args:", argv)
    const srcAddr = argv.sourceAddress;
    const PKSrc = argv.privatekey;
    const mnemonic = argv.mnemonic;
    const dstAddr = argv.destinationAddress;
    const amountToSend = argv.amount;
    const tokenType = (argv.token || 'TON').toUpperCase();
    const forwardAmount = argv.forwardAmount || '0.02';

    const TonWeb = new tonweb();
    const utils = TonWeb.utils;

    var pkBytes = null;

    if (mnemonic) {
        mnemonicArr = mnemonic.split(" ")
        console.log("Mnemonic is set. Generating a private key")
        keyPair = await tonMnemonic.mnemonicToKeyPair(mnemonicArr);
        console.log("keypair", keyPair);
        pkBytes = keyPair.secretKey
        console.log("got secret key from mnemonic:", arrayToHexString(pkBytes));
    } else pkBytes = utils.hexToBytes(PKSrc)

    if (pkBytes === null) throw Error("Unable to parse secret key from the provided key or mnemonic")

    const wallet = TonWeb.wallet.create({ address: srcAddr });
    const address = await wallet.getAddress();
    console.log("my address: " + address)

    await sleep(TON_API_DELAY);

    const balance = await TonWeb.getBalance(address);
    console.log("current TON balance: " + utils.fromNano(balance))
    await sleep(TON_API_DELAY);

    const seqno = await getValidSeqno(wallet, 10, 300)
    console.log("seqno:", seqno)
    await sleep(TON_API_DELAY);

    let transfer;

    if (tokenType === 'USDT') {
        // --- USDT (JETTON) transfer ---
        console.log("#### USDT transfer mode")
        const usdtMinter = new JettonMinter(TonWeb.provider, {
            address: USDT_MASTER_ADDRESS,
            adminAddress: address,
            jettonContentUri: 'https://tether.to',
            jettonWalletCodeHex: JettonWallet.codeHex
        });

        const userJettonWalletAddr = await usdtMinter.getJettonWalletAddress(address);
        console.log("USDT wallet address:", userJettonWalletAddr.toString(true, true, true))
        await sleep(TON_API_DELAY);

        const jettonWallet = new JettonWallet(TonWeb.provider, {
            address: userJettonWalletAddr.toString(true, true, true)
        });

        const jettonData = await jettonWallet.getData();
        const usdtBalance = jettonData.balance.toString();
        console.log("USDT balance (raw):", usdtBalance)
        console.log("USDT balance:", (parseInt(usdtBalance) / Math.pow(10, USDT_DECIMALS)).toFixed(2))
        await sleep(TON_API_DELAY);

        const jettonAmount = toUSDTUnits(amountToSend, utils);
        const dstAddress = new TonWeb.utils.Address(dstAddr);

        const transferPayload = await jettonWallet.createTransferBody({
            jettonAmount: jettonAmount,
            toAddress: dstAddress,
            responseAddress: address,
            forwardAmount: utils.toNano(forwardAmount),
            forwardPayload: null
        });

        const tonAmountForTx = utils.toNano(forwardAmount).add(utils.toNano('0.05')); // gas + forward

        transfer = wallet.methods.transfer({
            secretKey: pkBytes,
            toAddress: userJettonWalletAddr.toString(true, true, true),
            amount: tonAmountForTx,
            seqno: seqno,
            payload: transferPayload,
            sendMode: 3,
        });
    } else {
        // --- TON (native) transfer ---
        console.log("#### TON transfer mode")
        const deploy = wallet.deploy(pkBytes)
        console.log("Deployed:", deploy)
        await sleep(TON_API_DELAY);
        const deployFee = await deploy.estimateFee()
        console.log("deploy fee: ", deployFee)

        transfer = wallet.methods.transfer({
            secretKey: pkBytes,
            toAddress: dstAddr,
            amount: utils.toNano(amountToSend),
            seqno: seqno,
            payload: '',
            sendMode: 3,
        });
    }

    console.log("transfer:", transfer)
    await sleep(TON_API_DELAY);

    const transferFee = await transfer.estimateFee();
    console.log("transferFee:", transferFee)
    await sleep(TON_API_DELAY);

    console.log("##### starting transfer:")
    if (argv.dry) {
        console.log("dry run: do not sending transfer");
        return 0;
    }
    const transferSent = await transfer.send();
    console.log("transfer sent:", transferSent)
    await sleep(TON_API_DELAY);
}

recoverTon().catch(err => {
    console.error('Error:', err.message);
    process.exit(1);
});
