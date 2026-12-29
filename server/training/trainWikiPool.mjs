#!/usr/bin/env node
/**
 * Multi-Domain Wikipedia Knowledge Pool Trainer for BolBhai / Karjak.
 *
 * Fetches real, verified encyclopedic summaries from the public Wikipedia API
 * across 12 diverse knowledge domains, encodes each article into a durable
 * bi-hemispheric long-term cortical engram (UnderstandNet v3 48-dim embedding,
 * hemisphere/cortex routing, stability = 365 days), wires intra-hemispheric and
 * Corpus Callosum cross-hemispheric synapses, computes domain centroids, writes
 * `server/src/data/wikiKnowledge.json`, and evaluates retrieval precision & latency.
 *
 * Usage:
 *   node server/training/trainWikiPool.mjs
 *   node server/training/trainWikiPool.mjs --eval-only
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyHemisphere } from '../src/services/brainMemory.js';
import { keyWords } from '../src/services/habits.js';
import { baseNet, cosineSim, embed } from '../src/services/understand.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.resolve(__dirname, '../src/data/wikiKnowledge.json');

const USER_AGENT = 'BolBhaiKnowledgeTrainer/1.0 (https://github.com/Zagorden23/bolbhai; open-source educational agent)';
const BATCH_SIZE = 20;
const LONG_TERM_STABILITY_DAYS = 365;
const MAX_SYNAPSES_PER_ARTICLE = 6;
const MAX_CALLOSAL_PER_ARTICLE = 3;

export const WIKI_DOMAINS = [
  {
    id: 'physics_astronomy',
    label: 'Physics & Astronomy',
    defaultHemisphere: 'left',
    topics: [
      { title: 'Quantum mechanics', aliases: ['quantum physics', 'কোয়ান্টাম মেকানিক্স', 'क्वांटम यांत्रिकी'] },
      { title: 'General relativity', aliases: ['einstein gravity', 'সাধারণ আপেক্ষিকতা', 'सामान्य सापेक्षता'] },
      { title: 'Special relativity', aliases: ['e=mc2', 'time dilation', 'বিশেষ আপেক্ষিকতা'] },
      { title: 'Standard Model', aliases: ['standard model of particle physics', 'elementary particles'] },
      { title: 'Thermodynamics', aliases: ['laws of thermodynamics', 'entropy', 'তাপগতিবিদ্যা', 'ऊष्मागतिकी'] },
      { title: 'Electromagnetism', aliases: ['electromagnetic force', 'তড়িৎচুম্বকত্ব'] },
      { title: 'Black hole', aliases: ['event horizon', 'কৃষ্ণগহ্বর', 'ब्लैक होल'] },
      { title: 'Big Bang', aliases: ['origin of the universe', 'বিগ ব্যাং', 'মহাবিস্ফোরণ'] },
      { title: 'Dark matter', aliases: ['ডার্ক ম্যাটার'] },
      { title: 'Dark energy', aliases: ['ডার্ক এনার্জি'] },
      { title: 'Gravity', aliases: ['gravitation', 'মহাকর্ষ', 'गुरुत्वाकर्षण'] },
      { title: 'Speed of light', aliases: ['আলোর গতি', 'प्रकाश की गति'] },
      { title: 'Higgs boson', aliases: ['god particle', 'হিগস বোসন'] },
      { title: 'Nuclear fusion', aliases: ['নিউক্লীয় সংযোজন', 'পরমাণু ফিউশন'] },
      { title: 'Superconductivity', aliases: ['superconductor', 'অতিপরিবাহিতা'] },
      { title: 'James Webb Space Telescope', aliases: ['jwst', 'webb telescope'] },
      { title: 'Chandrayaan-3', aliases: ['chandrayaan 3', 'চন্দ্রযান ৩', 'चंद्रयान-3'] },
      { title: 'Aditya-L1', aliases: ['aditya l1', 'আদিত্য এল১'] },
      { title: 'ISRO', aliases: ['indian space research organisation', 'ইসরো', 'इसरो'] },
      { title: 'Solar System', aliases: ['সৌরজগৎ', 'सौर मंडल'] },
      { title: 'Milky Way', aliases: ['আকাশগঙ্গা ছায়াপথ', 'मिल्की वे'] },
      { title: 'Neutron star', aliases: ['pulsar', 'নিউট্রন তারা'] },
      { title: 'Gravitational wave', aliases: ['ligo', 'মহাকর্ষীয় তরঙ্গ'] },
      { title: "Maxwell's equations", aliases: ['maxwell equations'] },
      { title: 'Schrödinger equation', aliases: ['schrodinger equation', 'wave function'] },
      { title: 'Photoelectric effect', aliases: ['আলোক-তড়িৎ ক্রিয়া'] },
    ],
  },
  {
    id: 'computer_science_ai',
    label: 'Computer Science & AI',
    defaultHemisphere: 'left',
    topics: [
      { title: 'Artificial intelligence', aliases: ['ai', 'কৃত্রিম বুদ্ধিমত্তা', 'कृत्रिम बुद्धिमत्ता'] },
      { title: 'Machine learning', aliases: ['ml', 'মেশিন লার্নিং', 'मशीन लर्निंग'] },
      { title: 'Deep learning', aliases: ['ডিপ লার্নিং', 'डीप लर्निंग'] },
      { title: 'Transformer (deep learning architecture)', aliases: ['transformer architecture', 'transformer model', 'attention is all you need'] },
      { title: 'Large language model', aliases: ['llm', 'llms', 'লার্জ ল্যাঙ্গুয়েজ মডেল'] },
      { title: 'Neural network (machine learning)', aliases: ['artificial neural network', 'ann', 'নিউরাল নেটওয়ার্ক'] },
      { title: 'Reinforcement learning', aliases: ['rl', 'q-learning', 'রিইনফোর্সমেন্ট লার্নিং'] },
      { title: 'Attention (machine learning)', aliases: ['self-attention', 'scaled dot-product attention'] },
      { title: 'Backpropagation', aliases: ['backprop', 'ব্যাকপ্রপাগেশন'] },
      { title: 'Convolutional neural network', aliases: ['cnn', 'convnet'] },
      { title: 'Diffusion model', aliases: ['denoising diffusion', 'generative diffusion'] },
      { title: 'Algorithm', aliases: ['অ্যালগরিদম', 'एल्गोरिदम'] },
      { title: 'Data structure', aliases: ['ডাটা স্ট্রাকচার'] },
      { title: 'Time complexity', aliases: ['big o notation', 'asymptotic complexity'] },
      { title: 'Turing machine', aliases: ['alan turing machine'] },
      { title: 'Operating system', aliases: ['os', 'অপারেটিং সিস্টেম'] },
      { title: 'Linux', aliases: ['linux kernel', 'লিনাক্স'] },
      { title: 'Git', aliases: ['git version control'] },
      { title: 'HTTP', aliases: ['https', 'hypertext transfer protocol'] },
      { title: 'Transmission Control Protocol', aliases: ['tcp', 'tcp/ip'] },
      { title: 'Cryptography', aliases: ['encryption', 'ক্রিপ্টোগ্রাফি'] },
      { title: 'Public-key cryptography', aliases: ['asymmetric encryption', 'rsa', 'tls'] },
      { title: 'Blockchain', aliases: ['distributed ledger', 'ব্লকচেইন'] },
      { title: 'Database', aliases: ['dbms', 'ডাটাবেস'] },
      { title: 'SQL', aliases: ['structured query language'] },
      { title: 'Compiler', aliases: ['কম্পাইলার'] },
      { title: 'Quantum computing', aliases: ['qubit', 'কোয়ান্টাম কম্পিউটিং'] },
      { title: 'REST', aliases: ['restful api', 'representational state transfer'] },
      { title: 'WebSocket', aliases: ['websockets'] },
      { title: 'Docker (software)', aliases: ['docker container', 'containerization'] },
    ],
  },
  {
    id: 'mathematics_logic',
    label: 'Mathematics & Logic',
    defaultHemisphere: 'left',
    topics: [
      { title: 'Calculus', aliases: ['derivative', 'integral', 'ক্যালকুলাস', 'कलन'] },
      { title: 'Linear algebra', aliases: ['vector space', 'রৈখিক বীজগণিত'] },
      { title: 'Probability theory', aliases: ['probability', 'সম্ভাব্যতা তত্ত্ব'] },
      { title: "Bayes' theorem", aliases: ['bayes rule', 'bayesian inference', 'বেইজের উপপাদ্য'] },
      { title: 'Statistics', aliases: ['পরিসংখ্যান', 'सांख्यिकी'] },
      { title: 'Information theory', aliases: ['shannon entropy', 'claude shannon'] },
      { title: 'Graph theory', aliases: ['গ্রাফ তত্ত্ব'] },
      { title: 'Number theory', aliases: ['সংখ্যাতত্ত্ব'] },
      { title: 'Prime number', aliases: ['মৌলিক সংখ্যা', 'अभाज्य संख्या'] },
      { title: 'Fibonacci sequence', aliases: ['fibonacci numbers', 'ফিবোনাচ্চি ধারা'] },
      { title: "Euler's identity", aliases: ['euler formula'] },
      { title: 'Fourier transform', aliases: ['fft', 'ফুরিয়ার রূপান্তর'] },
      { title: 'Differential equation', aliases: ['ode', 'pde', 'অবকল সমীকরণ'] },
      { title: 'Game theory', aliases: ['nash equilibrium', 'গেম থিওরি'] },
      { title: 'Set theory', aliases: ['সেট তত্ত্ব'] },
      { title: 'Boolean algebra', aliases: ['logic gates', 'বুলিয়ান বীজগণিত'] },
      { title: 'Matrix (mathematics)', aliases: ['matrices', 'ম্যাট্রিক্স'] },
      { title: 'Eigenvalues and eigenvectors', aliases: ['eigenvalue', 'eigenvector'] },
      { title: 'Gradient descent', aliases: ['stochastic gradient descent', 'sgd', 'adam optimizer'] },
      { title: 'Normal distribution', aliases: ['gaussian distribution', 'bell curve'] },
      { title: 'Chaos theory', aliases: ['butterfly effect'] },
      { title: 'Topology', aliases: ['টপোলজি'] },
      { title: 'P versus NP problem', aliases: ['p vs np', 'np-complete'] },
      { title: 'Pi', aliases: ['π', 'পাই'] },
      { title: 'Pythagorean theorem', aliases: ['pythagoras theorem', 'পিথাগোরাসের উপপাদ্য'] },
    ],
  },
  {
    id: 'biology_medicine',
    label: 'Biology & Medicine',
    defaultHemisphere: 'bilateral',
    topics: [
      { title: 'DNA', aliases: ['deoxyribonucleic acid', 'ডিএনএ', 'डीएनए'] },
      { title: 'RNA', aliases: ['ribonucleic acid', 'mrna', 'আরএনএ'] },
      { title: 'CRISPR', aliases: ['crispr cas9', 'gene editing'] },
      { title: 'Evolution', aliases: ['darwin evolution', 'বিবর্তনবাদ', 'विकासवाद'] },
      { title: 'Natural selection', aliases: ['প্রাকৃতিক নির্বাচন'] },
      { title: 'Cell (biology)', aliases: ['জীবকোষ', 'कोशिका'] },
      { title: 'Photosynthesis', aliases: ['সালোকসংশ্লেষ', 'प्रकाश संश्लेषण'] },
      { title: 'Mitosis', aliases: ['মাইটোসিস'] },
      { title: 'Meiosis', aliases: ['মিয়োসিস'] },
      { title: 'Human brain', aliases: ['cerebral cortex', 'corpus callosum', 'মানব মস্তিষ্ক', 'मानव मस्तिष्क'] },
      { title: 'Neuron', aliases: ['synapse', 'নিউরন', 'तंत्रिका कोशिका'] },
      { title: 'Neuroplasticity', aliases: ['synaptic plasticity', 'brain plasticity'] },
      { title: 'Long-term potentiation', aliases: ['ltp', 'hebbian learning'] },
      { title: 'Immune system', aliases: ['রোগ প্রতিরোধ ক্ষমতা', 'प्रतिरक्षा प्रणाली'] },
      { title: 'Vaccine', aliases: ['immunization', 'টিকা', 'ভ্যাকসিন', 'टीका'] },
      { title: 'Antibiotic', aliases: ['penicillin', 'অ্যান্টিবায়োটিক'] },
      { title: 'Virus', aliases: ['ভাইরাস', 'वायरस'] },
      { title: 'Bacteria', aliases: ['ব্যাকটেরিয়া', 'जीवाणु'] },
      { title: 'Genetics', aliases: ['mendelian inheritance', 'জিনতত্ত্ব'] },
      { title: 'Epigenetics', aliases: ['এপিজেনেটিক্স'] },
      { title: 'Human genome', aliases: ['human genome project'] },
      { title: 'Metabolism', aliases: ['বিপাক', 'চয়াপচয়'] },
      { title: 'Circulatory system', aliases: ['cardiovascular system', 'রক্ত সংবহনতন্ত্র'] },
      { title: 'Endocrine system', aliases: ['hormones', 'অন্তঃক্ষরা তন্ত্র'] },
      { title: 'Stem cell', aliases: ['স্টেম সেল'] },
      { title: 'Cancer', aliases: ['oncology', 'ক্যান্সার', 'कैंसर'] },
      { title: 'Diabetes', aliases: ['diabetes mellitus', 'ডায়াবেটিস', 'মধুমেহ'] },
      { title: 'Human microbiome', aliases: ['gut microbiome'] },
    ],
  },
  {
    id: 'chemistry_materials',
    label: 'Chemistry & Materials',
    defaultHemisphere: 'left',
    topics: [
      { title: 'Periodic table', aliases: ['পর্যায় সারণি', 'आवर्त सारणी'] },
      { title: 'Atom', aliases: ['পরমাণু', 'परमाणु'] },
      { title: 'Chemical bond', aliases: ['covalent bond', 'ionic bond', 'রাসায়নিক বন্ধন'] },
      { title: 'Organic chemistry', aliases: ['জৈব রসায়ন', 'कार्बनिक रसायन'] },
      { title: 'Biochemistry', aliases: ['জৈব রসায়নবিদ্যা'] },
      { title: 'Electrochemistry', aliases: ['তড়িৎ রসায়ন'] },
      { title: 'Catalysis', aliases: ['catalyst', 'অনুঘটক'] },
      { title: 'Polymer', aliases: ['পলিমার'] },
      { title: 'Graphene', aliases: ['গ্রাফিন'] },
      { title: 'Semiconductor', aliases: ['অর্ধপরিবাহী', 'अर्धचालक'] },
      { title: 'Lithium-ion battery', aliases: ['li-ion battery', 'লিথিয়াম আয়ন ব্যাটারি'] },
      { title: 'Acid', aliases: ['অম্ল', 'অ্যাসিড', 'अम्ल'] },
      { title: 'Base (chemistry)', aliases: ['alkali', 'ক্ষার', 'क्षार'] },
      { title: 'pH', aliases: ['ph scale', 'acidity'] },
      { title: 'Redox', aliases: ['oxidation reduction', 'জারণ বিজারণ'] },
      { title: 'Chemical thermodynamics', aliases: ['gibbs free energy', 'enthalpy'] },
      { title: 'Quantum chemistry', aliases: ['molecular orbital'] },
      { title: 'Water', aliases: ['h2o', 'জল', 'जल'] },
      { title: 'Carbon', aliases: ['কার্বন', 'कार्बन'] },
      { title: 'Silicon', aliases: ['সিলিকন'] },
      { title: 'Hydrogen', aliases: ['হাইড্রোজেন'] },
      { title: 'Oxygen', aliases: ['অক্সিজেন'] },
      { title: 'Nitrogen', aliases: ['নাইট্রোজেন'] },
      { title: 'Gold', aliases: ['সোনা', 'সোনার'] },
      { title: 'Nanotechnology', aliases: ['ন্যানোটেকনোলজি'] },
    ],
  },
  {
    id: 'india_bengal_heritage',
    label: 'India & Bengal Heritage',
    defaultHemisphere: 'bilateral',
    topics: [
      { title: 'India', aliases: ['bharat', 'ভারত', 'भारत'] },
      { title: 'West Bengal', aliases: ['পশ্চিমবঙ্গ', 'पश्चिम बंगाल'] },
      { title: 'Kolkata', aliases: ['calcutta', 'কলকাতা', 'कोलकाता'] },
      { title: 'North 24 Parganas district', aliases: ['north 24 parganas', 'উত্তর ২৪ পরগনা', 'hasnabad district', 'basirhat'] },
      { title: 'Sundarbans', aliases: ['sundarban', 'সুন্দরবন', 'सुंदरबन'] },
      { title: 'Ganges', aliases: ['ganga', 'গঙ্গা', 'गंगा'] },
      { title: 'Hooghly River', aliases: ['hugli river', 'হুগলি নদী'] },
      { title: 'Constitution of India', aliases: ['indian constitution', 'ভারতের সংবিধান', 'সংবিধান', 'भारतीय संविधान', 'भारत का संविधान', 'संविधान'] },
      { title: 'Indian independence movement', aliases: ['ভারতের স্বাধীনতা আন্দোলন'] },
      { title: 'Bengal Renaissance', aliases: ['বাংলার নবজাগরণ'] },
      { title: 'Rabindranath Tagore', aliases: ['রবীন্দ্রনাথ ঠাকুর', 'রবি ঠাকুর', 'रबींद्रनाथ टैगोर'] },
      { title: 'Swami Vivekananda', aliases: ['স্বামী বিবেকানন্দ', 'स्वामी विवेकानंद'] },
      { title: 'Subhas Chandra Bose', aliases: ['netaji', 'নেতাজি সুভাষচন্দ্র বসু', 'सुभाष चंद्र बोस'] },
      { title: 'Satyendra Nath Bose', aliases: ['bose einstein', 'সত্যেন্দ্রনাথ বসু'] },
      { title: 'Jagadish Chandra Bose', aliases: ['জগদীশচন্দ্র বসু'] },
      { title: 'Meghnad Saha', aliases: ['মেঘনাদ সাহা'] },
      { title: 'C. V. Raman', aliases: ['raman effect', 'সি ভি রমন'] },
      { title: 'Srinivasa Ramanujan', aliases: ['রামানুজন', 'रामानुजन'] },
      { title: 'A. P. J. Abdul Kalam', aliases: ['apj abdul kalam', 'missile man of india', 'আব্দুল কালাম'] },
      { title: 'Satyajit Ray', aliases: ['সত্যজিৎ রায়', 'सत्यजीत रे'] },
      { title: 'Kazi Nazrul Islam', aliases: ['বিদ্রোহী কবি', 'কাজী নজরুল ইসলাম'] },
      { title: 'Ishwar Chandra Vidyasagar', aliases: ['ঈশ্বরচন্দ্র বিদ্যাসাগর'] },
      { title: 'Raja Ram Mohan Roy', aliases: ['রাজা রামমোহন রায়'] },
      { title: 'Bankim Chandra Chatterjee', aliases: ['বঙ্কিমচন্দ্র চট্টোপাধ্যায়', 'vande mataram'] },
      { title: 'Bengali language', aliases: ['bangla', 'বাংলা ভাষা'] },
      { title: 'Hindi', aliases: ['হিন্দি ভাষা', 'हिन्दी'] },
      { title: 'Sanskrit', aliases: ['সংস্কৃত ভাষা', 'संस्कृत'] },
      { title: 'Maurya Empire', aliases: ['ashoka', 'মৌর্য সাম্রাজ্য'] },
      { title: 'Gupta Empire', aliases: ['গুপ্ত সাম্রাজ্য'] },
      { title: 'Indus Valley Civilisation', aliases: ['harappan civilization', 'সিন্ধু সভ্যতা', 'सिंधु घाटी सभ्यता'] },
      { title: 'Mughal Empire', aliases: ['মুঘল সাম্রাজ্য', 'मुगल साम्राज्य'] },
      { title: 'Victoria Memorial, Kolkata', aliases: ['victoria memorial', 'ভিক্টোরিয়া মেমোরিয়াল'] },
      { title: 'Howrah Bridge', aliases: ['rabindra setu', 'হাওড়া ব্রিজ'] },
      { title: 'Santiniketan', aliases: ['visva-bharati', 'শান্তিনিকেতন'] },
      { title: 'Darjeeling Himalayan Railway', aliases: ['darjeeling toy train', 'দার্জিলিং হিমালয়ান রেলওয়ে'] },
    ],
  },
  {
    id: 'world_history',
    label: 'World History',
    defaultHemisphere: 'right',
    topics: [
      { title: 'Ancient Egypt', aliases: ['pyramids', 'প্রাচীন মিশর'] },
      { title: 'Ancient Greece', aliases: ['প্রাচীন গ্রিস'] },
      { title: 'Roman Empire', aliases: ['রোমান সাম্রাজ্য'] },
      { title: 'Silk Road', aliases: ['রেশম পথ'] },
      { title: 'Middle Ages', aliases: ['medieval period', 'মধ্যযুগ'] },
      { title: 'Renaissance', aliases: ['রেনেসাঁ'] },
      { title: 'Age of Enlightenment', aliases: ['enlightenment'] },
      { title: 'Scientific Revolution', aliases: ['বৈজ্ঞানিক বিপ্লব'] },
      { title: 'Industrial Revolution', aliases: ['শিল্প বিপ্লব', 'औद्योगिक क्रांति'] },
      { title: 'French Revolution', aliases: ['ফরাসি বিপ্লব', 'फ्रांसीसी क्रांति'] },
      { title: 'American Revolution', aliases: ['আমেরিকান বিপ্লব'] },
      { title: 'World War I', aliases: ['ww1', 'first world war', 'প্রথম বিশ্বযুদ্ধ'] },
      { title: 'World War II', aliases: ['ww2', 'second world war', 'দ্বিতীয় বিশ্বযুদ্ধ'] },
      { title: 'Cold War', aliases: ['শীতল যুদ্ধ', 'স্নায়ুযুদ্ধ'] },
      { title: 'Space Race', aliases: ['apollo 11', 'মহাকাশ প্রতিযোগিতা'] },
      { title: 'Decolonization', aliases: ['বিউপনিবেশায়ন'] },
      { title: 'United Nations', aliases: ['un', 'জাতিসংঘ', 'রাষ্ট্রসংঘ', 'संयुक्त राष्ट्र'] },
      { title: 'Printing press', aliases: ['gutenberg', 'ছাপাখানা'] },
      { title: 'Mesopotamia', aliases: ['মেসোপটেমিয়া'] },
      { title: 'Ottoman Empire', aliases: ['উসমানীয় সাম্রাজ্য'] },
      { title: 'Byzantine Empire', aliases: ['বাইজেন্টাইন সাম্রাজ্য'] },
      { title: 'Meiji Restoration', aliases: ['মেইজি পুনরুদ্ধার'] },
      { title: 'Fall of the Berlin Wall', aliases: ['berlin wall'] },
    ],
  },
  {
    id: 'geography_earth',
    label: 'Geography & Earth Science',
    defaultHemisphere: 'bilateral',
    topics: [
      { title: 'Earth', aliases: ['পৃথিবী', 'पृथ्वी'] },
      { title: 'Plate tectonics', aliases: ['পাতের সঞ্চালন', 'প্লেট টেকটনিক্স'] },
      { title: 'Atmosphere of Earth', aliases: ['পৃথিবীর বায়ুমণ্ডল'] },
      { title: 'Climate change', aliases: ['global warming', 'জলবায়ু পরিবর্তন', 'जलवायु परिवर्तन'] },
      { title: 'Monsoon', aliases: ['মৌসুমী বায়ু', 'মানসুন', 'मानसून'] },
      { title: 'Greenhouse effect', aliases: ['গ্রিনহাউস প্রভাব'] },
      { title: 'Water cycle', aliases: ['hydrologic cycle', 'জলচক্র'] },
      { title: 'Himalayas', aliases: ['হিমালয়', 'हिमालय'] },
      { title: 'Mount Everest', aliases: ['এভারেস্ট', 'माउंट एवरेस्ट'] },
      { title: 'Amazon rainforest', aliases: ['আমাজন অরণ্য'] },
      { title: 'Sahara', aliases: ['sahara desert', 'সাহারা মরুভূমি'] },
      { title: 'Pacific Ocean', aliases: ['প্রশান্ত মহাসাগর'] },
      { title: 'Indian Ocean', aliases: ['ভারত মহাসাগর'] },
      { title: 'Bay of Bengal', aliases: ['বঙ্গোপসাগর', 'बंगाल की खाड़ी'] },
      { title: 'Arctic', aliases: ['সুমেরু'] },
      { title: 'Antarctica', aliases: ['কুমেরু', 'অ্যান্টার্কটিকা'] },
      { title: 'Earthquake', aliases: ['ভূমিকম্প', 'भूकंप'] },
      { title: 'Volcano', aliases: ['আগ্নেয়গিরি', 'ज्वालामुखी'] },
      { title: 'Tropical cyclone', aliases: ['cyclone', 'hurricane', 'typhoon', 'ঘূর্ণিঝড়'] },
      { title: 'Ecosystem', aliases: ['বাস্তুতন্ত্র'] },
      { title: 'Biodiversity', aliases: ['জীববৈচিত্র্য'] },
      { title: 'Ozone layer', aliases: ['ওজোন স্তর'] },
      { title: 'Ocean current', aliases: ['সমুদ্রস্রোত'] },
      { title: 'River delta', aliases: ['গঙ্গা-ব্রহ্মপুত্র বদ্বীপ', 'বদ্বীপ'] },
    ],
  },
  {
    id: 'engineering_tech',
    label: 'Engineering & Technology',
    defaultHemisphere: 'left',
    topics: [
      { title: 'Electrical engineering', aliases: ['তড়িৎ প্রকৌশল'] },
      { title: 'Mechanical engineering', aliases: ['যন্ত্রকৌশল'] },
      { title: 'Aerospace engineering', aliases: ['মহাকাশ প্রকৌশল'] },
      { title: 'Civil engineering', aliases: ['পুরকৌশল'] },
      { title: 'Robotics', aliases: ['রোবোটিক্স', 'रोबोटिक्स'] },
      { title: 'Transistor', aliases: ['mosfet', 'ট্রানজিস্টর'] },
      { title: 'Integrated circuit', aliases: ['microchip', 'ic', 'চিপ'] },
      { title: 'Microprocessor', aliases: ['cpu', 'প্রসেসর'] },
      { title: 'Graphics processing unit', aliases: ['gpu', 'cuda'] },
      { title: 'Fiber-optic communication', aliases: ['optical fiber', 'অপটিক্যাল ফাইবার'] },
      { title: '5G', aliases: ['5g network', '৫জি'] },
      { title: 'Satellite', aliases: ['কৃত্রিম উপগ্রহ'] },
      { title: 'Global Positioning System', aliases: ['gps', 'জিপিএস'] },
      { title: 'Solar cell', aliases: ['photovoltaic', 'সৌরকোষ'] },
      { title: 'Wind turbine', aliases: ['বায়ুশক্তি'] },
      { title: 'Electric vehicle', aliases: ['ev', 'বৈদ্যুতিক গাড়ি'] },
      { title: 'Internal combustion engine', aliases: ['ice engine'] },
      { title: 'Jet engine', aliases: ['turbofan', 'জেট ইঞ্জিন'] },
      { title: '3D printing', aliases: ['additive manufacturing', 'থ্রিডি প্রিন্টিং'] },
      { title: 'Rocket', aliases: ['রকেট'] },
      { title: 'Laser', aliases: ['লেজার'] },
      { title: 'Radar', aliases: ['রাডার'] },
      { title: 'Electric battery', aliases: ['ব্যাটারি'] },
      { title: 'Electrical grid', aliases: ['power grid'] },
      { title: 'Internet', aliases: ['ইন্টারনেট', 'इंटरनेट'] },
    ],
  },
  {
    id: 'economics_civics',
    label: 'Economics & Civics',
    defaultHemisphere: 'left',
    topics: [
      { title: 'Economics', aliases: ['অর্থনীতি', 'अर्थशास्त्र'] },
      { title: 'Macroeconomics', aliases: ['সামষ্টিক অর্থনীতি'] },
      { title: 'Microeconomics', aliases: ['ব্যষ্টিক অর্থনীতি'] },
      { title: 'Inflation', aliases: ['মুদ্রাস্ফীতি', 'मुद्रास्फीति'] },
      { title: 'Gross domestic product', aliases: ['gdp', 'জিডিপি'] },
      { title: 'Monetary policy', aliases: ['repo rate', 'আর্থিক নীতি'] },
      { title: 'Fiscal policy', aliases: ['রাজস্ব নীতি'] },
      { title: 'Central bank', aliases: ['কেন্দ্রীয় ব্যাংক'] },
      { title: 'Reserve Bank of India', aliases: ['rbi', 'ভারতীয় রিজার্ভ ব্যাঙ্ক'] },
      { title: 'Stock market', aliases: ['share market', 'শেয়ার বাজার'] },
      { title: 'Supply and demand', aliases: ['চাহিদা ও যোগান'] },
      { title: 'International trade', aliases: ['আন্তর্জাতিক বাণিজ্য'] },
      { title: 'Democracy', aliases: ['গণতন্ত্র', 'लोकतंत्र'] },
      { title: 'Human rights', aliases: ['মানবাধিকার'] },
      { title: 'International law', aliases: ['আন্তর্জাতিক আইন'] },
      { title: 'World Health Organization', aliases: ['who', 'বিশ্ব স্বাস্থ্য সংস্থা'] },
      { title: 'World Trade Organization', aliases: ['wto', 'বিশ্ব বাণিজ্য সংস্থা'] },
      { title: 'Sustainable Development Goals', aliases: ['sdg', 'sdgs', 'টেকসই উন্নয়ন লক্ষ্যমাত্রা'] },
      { title: 'Unified Payments Interface', aliases: ['upi', 'ইউপিআই', 'यूपीआई'] },
      { title: 'Cryptocurrency', aliases: ['bitcoin', 'ক্রিপ্টোকারেন্সি'] },
    ],
  },
  {
    id: 'literature_arts_philosophy',
    label: 'Literature, Arts & Philosophy',
    defaultHemisphere: 'right',
    topics: [
      { title: 'Philosophy', aliases: ['দর্শন', 'दर्शनशास्त्र'] },
      { title: 'Epistemology', aliases: ['জ্ঞানতত্ত্ব'] },
      { title: 'Ethics', aliases: ['নীতিশাস্ত্র'] },
      { title: 'Logic', aliases: ['যুক্তিবিদ্যা'] },
      { title: 'Stoicism', aliases: ['stoic philosophy'] },
      { title: 'Existentialism', aliases: ['অস্তিত্ববাদ'] },
      { title: 'Vedanta', aliases: ['advaita vedanta', 'বেদান্ত', 'वेदांत'] },
      { title: 'Buddhism', aliases: ['gautama buddha', 'বৌদ্ধধর্ম', 'बौद्ध धर्म'] },
      { title: 'Yoga', aliases: ['যোগব্যায়াম', 'योग'] },
      { title: 'Classical music', aliases: ['ধ্রুপদী সঙ্গীত'] },
      { title: 'Hindustani classical music', aliases: ['raga', 'হিন্দুস্তানি শাস্ত্রীয় সঙ্গীত'] },
      { title: 'Carnatic music', aliases: ['কর্ণাটকী সঙ্গীত'] },
      { title: 'Rabindra Sangeet', aliases: ['রবীন্দ্রসঙ্গীত'] },
      { title: 'Cinema of India', aliases: ['bollywood', 'ভারতীয় চলচ্চিত্র'] },
      { title: 'Architecture', aliases: ['স্থাপত্য'] },
      { title: 'Impressionism', aliases: ['ইম্প্রেশনিজম'] },
      { title: 'Surrealism', aliases: ['পরাবাস্তববাদ'] },
      { title: 'William Shakespeare', aliases: ['শেকসপিয়র'] },
      { title: 'Homer', aliases: ['iliad', 'odyssey', 'হোমার'] },
      { title: 'Mahabharata', aliases: ['মহাভারত', 'महाभारत'] },
      { title: 'Ramayana', aliases: ['রামায়ণ', 'रामायण'] },
      { title: 'Upanishads', aliases: ['উপনিষদ', 'उपनिषद'] },
      { title: 'Bhagavad Gita', aliases: ['গীতা', 'भगवद्गीता'] },
      { title: 'Kalidasa', aliases: ['কালিদাস', 'कालिदास'] },
      { title: 'Literature', aliases: ['সাহিত্য', 'साहित्य'] },
    ],
  },
  {
    id: 'space_everyday_science',
    label: 'Space & Everyday Science',
    defaultHemisphere: 'bilateral',
    topics: [
      { title: 'Astronomy', aliases: ['জ্যোতির্বিজ্ঞান', 'खगोल विज्ञान'] },
      { title: 'Astrophysics', aliases: ['জ্যোতিঃপদার্থবিজ্ঞান'] },
      { title: 'Mars', aliases: ['মঙ্গল গ্রহ', 'मंगल ग्रह'] },
      { title: 'Moon', aliases: ['চাঁদ', 'चंद्रमा'] },
      { title: 'Sun', aliases: ['সূর্য', 'सूर्य'] },
      { title: 'Exoplanet', aliases: ['বহির্গ্রহ'] },
      { title: 'International Space Station', aliases: ['iss', 'আন্তর্জাতিক মহাকাশ স্টেশন'] },
      { title: 'Hubble Space Telescope', aliases: ['hubble'] },
      { title: 'Voyager program', aliases: ['voyager 1', 'voyager 2'] },
      { title: 'Nutrition', aliases: ['পুষ্টি', 'पोषण'] },
      { title: 'Sleep', aliases: ['rem sleep', 'ঘুম', 'नींद'] },
      { title: 'Memory', aliases: ['human memory', 'working memory', 'long-term memory', 'স্মৃতিশক্তি'] },
      { title: 'Psychology', aliases: ['মনোবিজ্ঞান', 'मनोविज्ञान'] },
      { title: 'Cognitive bias', aliases: ['confirmation bias'] },
      { title: 'Scientific method', aliases: ['বৈজ্ঞানিক পদ্ধতি'] },
      { title: 'Critical thinking', aliases: ['সমালোচনামূলক চিন্তাভাবনা'] },
      { title: 'Acoustics', aliases: ['শব্দবিজ্ঞান'] },
      { title: 'Optics', aliases: ['আলোকবিজ্ঞান'] },
      { title: 'Color', aliases: ['colour', 'রঙ'] },
      { title: 'Electricity', aliases: ['বিদ্যুৎ', 'बिजली'] },
      { title: 'Magnetism', aliases: ['চুম্বকত্ব'] },
      { title: 'Sound', aliases: ['শব্দ', 'ধ্বনি'] },
      { title: 'Time', aliases: ['সময়', 'समय'] },
      { title: 'International System of Units', aliases: ['si units', 'metric system'] },
    ],
  },
  { id: 'people', label: 'People', defaultHemisphere: 'bilateral', topics: [] }, // from Wikipedia's list of vital articles
];

function cleanSummary(raw, maxLen = 460) {
  const collapsed = String(raw || '')
    .replace(/\([^)]*listen[^)]*\)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (collapsed.length <= maxLen) return collapsed;
  const slice = collapsed.slice(0, maxLen);
  const lastStop = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('! '), slice.lastIndexOf('? '));
  if (lastStop > maxLen * 0.55) return slice.slice(0, lastStop + 1).trim();
  return `${slice.trim().replace(/[,;:\s]+$/, '')}…`;
}

function roundVec(vec, digits = 4) {
  const factor = 10 ** digits;
  return Array.from(vec, (v) => Math.round(v * factor) / factor);
}

function normalizeVec(arr) {
  let normSq = 0;
  for (let i = 0; i < arr.length; i += 1) normSq += arr[i] * arr[i];
  const inv = 1 / (Math.sqrt(normSq) + 1e-8);
  return arr.map((v) => v * inv);
}

function kwOverlap(aWords, bSet) {
  if (!aWords.length || !bSet.size) return 0;
  let shared = 0;
  for (const w of aWords) if (bSet.has(w)) shared += 1;
  return shared / Math.min(aWords.length, bSet.size);
}

function crosses(h1, h2) {
  return (h1 === 'left' && h2 === 'right') || (h1 === 'right' && h2 === 'left') || h1 === 'bilateral' || h2 === 'bilateral';
}

// Wikipedia's own list of its 1,000 most important topics: which part of it belongs to which domain here.
const VITAL_DOMAINS = {
  People: 'people',
  History: 'world_history',
  Geography: 'geography_earth',
  Arts: 'literature_arts_philosophy',
  'Everyday life': 'space_everyday_science',
  'Philosophy and religion': 'literature_arts_philosophy',
  'Society and social sciences': 'economics_civics',
  'Health, medicine and disease': 'biology_medicine',
  Science: 'space_everyday_science',
  Technology: 'engineering_tech',
  Mathematics: 'mathematics_logic',
};

async function vitalTopics() {
  const json = await askWikipedia({ action: 'parse', page: 'Wikipedia:Vital_articles/Level/3', prop: 'wikitext', redirects: '1' });
  const topics = [];
  let domain = '';
  for (const line of json.parse.wikitext.split('\n')) {
    const heading = /^==\s*([^=]+?)\s*==/.exec(line)?.[1];
    if (heading) domain = VITAL_DOMAINS[heading] || '';
    if (!domain || !/^[#*]/.test(line.trim())) continue;
    for (const [, title] of line.matchAll(/\[\[([^\]|#:]+)(?:\|[^\]]*)?\]\]/g)) topics.push({ title, domain });
  }
  if (topics.length < 900) throw new Error(`Only ${topics.length} vital topics found: the page looks different now.`);
  return topics;
}

/** The Hindi and Bengali names of these articles: title -> names. */
async function otherNames(titles) {
  const names = new Map();
  for (const lllang of ['hi', 'bn']) {
    const json = await askWikipedia({ action: 'query', titles: titles.join('|'), prop: 'langlinks', lllang, lllimit: 'max' });
    for (const page of json?.query?.pages || []) {
      for (const link of page.langlinks || []) names.set(page.title, [...(names.get(page.title) || []), link.title.replace(/\s*\([^)]*\)$/, '')]);
    }
  }
  return names;
}

/** What the introduction says beyond the summary, as words to find the article by: "Gitanjali" leads to Tagore. */
function moreWords(extract, summary) {
  const known = new Set(keyWords(summary));
  const rest = String(extract || '').slice(summary.length, 6000);
  const named = new Set((rest.match(/\p{Lu}[\p{L}\p{M}]+/gu) || []).map((w) => w.toLowerCase())); // names say more than other words
  const words = [...new Set(keyWords(rest))].filter((w) => w.length > 3 && !known.has(w));
  return [...words.filter((w) => named.has(w)), ...words.filter((w) => !named.has(w))].slice(0, 90).join(' ');
}

async function askWikipedia(query) {
  const url = `https://en.wikipedia.org/w/api.php?${new URLSearchParams({ ...query, format: 'json', formatversion: '2' })}`;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const res = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
    });
    if (res.ok) return res.json();
    if (res.status === 429 || res.status >= 500) {
      await new Promise((r) => setTimeout(r, 800 * attempt));
      continue;
    }
    throw new Error(`Wikipedia API returned HTTP ${res.status}`);
  }
  throw new Error('Wikipedia API batch failed after 3 attempts');
}

async function fetchWikipediaBatch(titles) {
  return askWikipedia({
    action: 'query',
    redirects: '1',
    titles: titles.join('|'),
    prop: 'extracts|description|info|revisions',
    inprop: 'url',
    exintro: '1',
    explaintext: '1',
    exlimit: 'max',
    rvprop: 'timestamp',
  });
}

function buildSynapticGraph(articles) {
  const pre = articles.map((a) => {
    const words = keyWords(`${a.title} ${a.description} ${a.aliases.join(' ')} ${a.summary}`);
    return { id: a.id, domain: a.domain, hemisphere: a.hemisphere, vec: a.embedding, words, wordSet: new Set(words) };
  });

  let totalSynapses = 0;
  let callosalBridges = 0;

  for (let i = 0; i < articles.length; i += 1) {
    const a = pre[i];
    const callosal = [];
    const intra = [];

    for (let j = 0; j < articles.length; j += 1) {
      if (i === j) continue;
      const b = pre[j];
      const sim = Math.max(0, cosineSim(a.vec, b.vec));
      const kw = kwOverlap(a.words, b.wordSet);
      const sameDomain = a.domain === b.domain ? 0.08 : 0;
      const score = 0.58 * sim + 0.34 * kw + sameDomain;
      if (score < 0.34) continue;
      const weight = Math.min(0.95, Math.round(score * 1000) / 1000);
      if (crosses(a.hemisphere, b.hemisphere)) {
        callosal.push({ targetId: b.id, weight, kind: 'callosal' });
      } else {
        intra.push({ targetId: b.id, weight, kind: 'associative' });
      }
    }

    callosal.sort((x, y) => y.weight - x.weight);
    intra.sort((x, y) => y.weight - x.weight);

    const synapses = [];
    const seen = new Set();
    const pushList = (list, cap) => {
      let c = 0;
      for (const s of list) {
        if (synapses.length >= MAX_SYNAPSES_PER_ARTICLE || c >= cap) break;
        if (seen.has(s.targetId)) continue;
        seen.add(s.targetId);
        synapses.push(s);
        c += 1;
      }
    };
    pushList(callosal, MAX_CALLOSAL_PER_ARTICLE);
    pushList(intra, MAX_SYNAPSES_PER_ARTICLE);
    pushList(callosal, MAX_SYNAPSES_PER_ARTICLE);

    articles[i].synapses = synapses;
    totalSynapses += synapses.length;
    callosalBridges += synapses.filter((s) => s.kind === 'callosal').length;
  }

  return { totalSynapses, callosalBridges };
}

function buildDomainCentroids(articles) {
  const buckets = new Map();
  for (const a of articles) {
    if (!buckets.has(a.domain)) buckets.set(a.domain, []);
    buckets.get(a.domain).push(a.embedding);
  }
  const centroids = {};
  for (const [domain, vecs] of buckets) {
    const dim = vecs[0]?.length || 48;
    const sum = new Array(dim).fill(0);
    for (const v of vecs) {
      for (let k = 0; k < dim; k += 1) sum[k] += v[k];
    }
    centroids[domain] = roundVec(normalizeVec(sum), 4);
  }
  return centroids;
}

async function trainPool() {
  const t0 = Date.now();
  baseNet(); // ensure UnderstandNet v3 is loaded
  const plan = [];
  const seenRequested = new Set();

  for (const dom of WIKI_DOMAINS) {
    for (const item of dom.topics) {
      const key = item.title.toLowerCase();
      if (seenRequested.has(key)) continue;
      seenRequested.add(key);
      plan.push({
        requestedTitle: item.title,
        aliases: item.aliases || [],
        domain: dom.id,
        domainLabel: dom.label,
        defaultHemisphere: dom.defaultHemisphere,
      });
    }
  }

  for (const { title, domain } of await vitalTopics()) {
    if (seenRequested.has(title.toLowerCase())) continue;
    seenRequested.add(title.toLowerCase());
    const dom = WIKI_DOMAINS.find((d) => d.id === domain);
    plan.push({ requestedTitle: title, aliases: [], domain, domainLabel: dom.label, defaultHemisphere: dom.defaultHemisphere });
  }

  console.log(`[trainWikiPool] Fetching ${plan.length} Wikipedia articles across ${WIKI_DOMAINS.length} domains...`);
  const fetchedMap = new Map(); // normalized/canonical title -> page
  const redirectMap = new Map(); // from -> to
  const normalizedMap = new Map(); // from -> to
  const names = new Map(); // title -> its Hindi and Bengali names

  for (let i = 0; i < plan.length; i += BATCH_SIZE) {
    const batch = plan.slice(i, i + BATCH_SIZE);
    const json = await fetchWikipediaBatch(batch.map((b) => b.requestedTitle));
    for (const n of json?.query?.normalized || []) normalizedMap.set(n.from, n.to);
    for (const r of json?.query?.redirects || []) redirectMap.set(r.from, r.to);
    for (const page of json?.query?.pages || []) {
      if (page.missing || !page.extract || /may refer to:/i.test(page.extract.slice(0, 140))) continue;
      fetchedMap.set(page.title, page);
    }
    for (const [title, found] of await otherNames(batch.map((b) => redirectMap.get(b.requestedTitle) || b.requestedTitle))) names.set(title, found);
    process.stdout.write(`  batch ${Math.min(plan.length, i + BATCH_SIZE)}/${plan.length} (${fetchedMap.size} verified)\r`);
    if (i + BATCH_SIZE < plan.length) await new Promise((r) => setTimeout(r, 200));
  }
  console.log('');

  const articles = [];
  const seenPageIds = new Set();
  const missing = [];

  for (const item of plan) {
    let resolved = item.requestedTitle;
    if (normalizedMap.has(resolved)) resolved = normalizedMap.get(resolved);
    if (redirectMap.has(resolved)) resolved = redirectMap.get(resolved);
    const page = fetchedMap.get(resolved) || fetchedMap.get(item.requestedTitle);
    if (!page || seenPageIds.has(page.pageid)) {
      if (!page) missing.push(item.requestedTitle);
      continue;
    }
    seenPageIds.add(page.pageid);

    const summary = cleanSummary(page.extract, 460);
    if (summary.length < 40) {
      missing.push(item.requestedTitle);
      continue;
    }
    const description = cleanSummary(page.description || '', 120);
    const aliases = [
      ...new Set(
        [item.requestedTitle !== page.title ? item.requestedTitle : '', ...(item.aliases || []), ...(names.get(page.title) || [])]
          .map((s) => String(s || '').trim())
          .filter((s) => s && s.toLowerCase() !== page.title.toLowerCase()),
      ),
    ];

    const embedText = `${page.title}. ${description}. ${aliases.join(' ')}. ${summary}`;
    const embedding = roundVec(embed(embedText), 4);
    const cls = classifyHemisphere(`${page.title}: ${summary}`, 'fact', {
      explicitHemisphere: item.defaultHemisphere === 'bilateral' ? '' : '',
    });
    // Respect domain lateralization unless classifier finds a strong bilateral bridge.
    const hemisphere = cls.hemisphere === 'bilateral' ? 'bilateral' : item.defaultHemisphere;
    const slug = page.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '')
      .slice(0, 64);

    articles.push({
      id: `wiki_${slug}`,
      pageId: page.pageid,
      title: page.title,
      domain: item.domain,
      description,
      summary,
      more: moreWords(page.extract, summary),
      aliases,
      url: page.fullurl || `https://en.wikipedia.org/wiki/${encodeURIComponent(page.title.replace(/ /g, '_'))}`,
      revisionAt: page.revisions?.[0]?.timestamp?.slice(0, 10) || new Date().toISOString().slice(0, 10),
      hemisphere,
      cortex: 'semantic',
      stability: LONG_TERM_STABILITY_DAYS,
      embedding,
      synapses: [],
    });
  }

  console.log(`[trainWikiPool] Wiring bi-hemispheric & Corpus Callosum connectome across ${articles.length} articles...`);
  const { totalSynapses, callosalBridges } = buildSynapticGraph(articles);
  const centroids = buildDomainCentroids(articles);

  const domainStats = WIKI_DOMAINS.map((d) => ({
    id: d.id,
    label: d.label,
    count: articles.filter((a) => a.domain === d.id).length,
  }));

  const bodyForHash = JSON.stringify({ articles: articles.map((a) => [a.id, a.title, a.pageId, a.revisionAt]) });
  const sha256 = crypto.createHash('sha256').update(bodyForHash).digest('hex').slice(0, 16);

  const payload = {
    version: 1,
    source: 'Wikipedia (en.wikipedia.org public API)',
    license: 'CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/); the authors are named in the history of each article',
    trainedAt: new Date().toISOString(),
    embeddingModel: `UnderstandNet v${baseNet().version || 3} (48-dim)`,
    stabilityDays: LONG_TERM_STABILITY_DAYS,
    sha256,
    stats: {
      totalArticles: articles.length,
      totalDomains: domainStats.filter((d) => d.count > 0).length,
      totalSynapses,
      callosalBridges,
      leftCount: articles.filter((a) => a.hemisphere === 'left').length,
      rightCount: articles.filter((a) => a.hemisphere === 'right').length,
      bilateralCount: articles.filter((a) => a.hemisphere === 'bilateral').length,
      skipped: missing.length,
    },
    domains: domainStats,
    centroids,
    articles,
  };

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, `${JSON.stringify(payload)}\n`, 'utf8');
  const kb = (fs.statSync(OUT_PATH).size / 1024).toFixed(1);
  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);

  console.log(`[trainWikiPool] Saved ${OUT_PATH} (${kb} KB) in ${elapsed}s`);
  console.log('[trainWikiPool] Stats:', JSON.stringify(payload.stats));
  if (missing.length) console.log(`[trainWikiPool] Skipped/missing (${missing.length}): ${missing.join(', ')}`);
  return payload;
}

const EVAL_QUERIES = [
  { q: 'Explain quantum mechanics and wave-particle duality', expect: 'Quantum mechanics' },
  { q: 'What is Chandrayaan-3 mission by ISRO?', expect: 'Chandrayaan-3' },
  { q: 'How does the Transformer architecture use self-attention?', expect: 'Transformer (deep learning)' },
  { q: 'What is backpropagation in neural networks?', expect: 'Backpropagation' },
  { q: "State Bayes' theorem in probability", expect: "Bayes' theorem" },
  { q: 'What is the Fourier transform used for?', expect: 'Fourier transform' },
  { q: 'How does CRISPR gene editing work?', expect: 'CRISPR' },
  { q: 'Explain long-term potentiation and synaptic plasticity in memory', expect: 'Long-term potentiation' },
  { q: 'What is graphene made of?', expect: 'Graphene' },
  { q: 'How do lithium-ion batteries store energy?', expect: 'Lithium-ion battery' },
  { q: 'রবীন্দ্রনাথ ঠাকুর সম্পর্কে বলো', expect: 'Rabindranath Tagore' },
  { q: 'সুন্দরবন কোথায় অবস্থিত?', expect: 'Sundarbans' },
  { q: 'Tell me about Satyendra Nath Bose', expect: 'Satyendra Nath Bose' },
  { q: 'What is North 24 Parganas district in West Bengal?', expect: 'North 24 Parganas district' },
  { q: 'What caused the Industrial Revolution?', expect: 'Industrial Revolution' },
  { q: 'How do plate tectonics cause earthquakes?', expect: 'Plate tectonics' },
  { q: 'How does GPS satellite positioning work?', expect: 'Global Positioning System' },
  { q: 'What is UPI Unified Payments Interface in India?', expect: 'Unified Payments Interface' },
  { q: 'What is Stoicism in philosophy?', expect: 'Stoicism' },
  { q: 'সালোকসংশ্লেষ কী?', expect: 'Photosynthesis' },
  { q: 'What is the Voyager space program?', expect: 'Voyager program' },
  { q: 'भारत का संविधान क्या है?', expect: 'Constitution of India' },
  { q: 'Explain the Scientific method', expect: 'Scientific method' },
  { q: 'What is Rabindra Sangeet?', expect: 'Rabindra Sangeet' },
];

const NEGATIVE_QUERIES = [
  'hello how are you',
  'increase the volume to full',
  'open youtube app from the taskbar',
  'what is the weather in Hasnabad right now',
  'remind me at 7pm to drink water',
  'thanks good job',
];

async function evaluatePool() {
  const { recallWikiKnowledge, getWikiPool } = await import('../src/services/wikiMemory.js');
  baseNet();
  const pool = getWikiPool();
  // Warm JIT with one dummy query before measuring steady-state latency
  recallWikiKnowledge('quantum mechanics', { limit: 1 });
  let top1 = 0;
  let top3 = 0;
  const times = [];

  for (const tc of EVAL_QUERIES) {
    const start = performance.now();
    const hits = recallWikiKnowledge(tc.q, { limit: 3 });
    times.push(performance.now() - start);
    const titles = hits.map((h) => h.title);
    if (titles[0] === tc.expect) top1 += 1;
    if (titles.includes(tc.expect)) top3 += 1;
    else console.log(`  [MISS] "${tc.q}" -> got [${titles.join(', ')}], expected "${tc.expect}"`);
  }

  let falsePositives = 0;
  for (const neg of NEGATIVE_QUERIES) {
    const hits = recallWikiKnowledge(neg, { limit: 3 });
    if (hits.length > 0) {
      falsePositives += 1;
      console.log(`  [FP] "${neg}" -> [${hits.map((h) => `${h.title}(${h.score})`).join(', ')}]`);
    }
  }

  const avgMs = times.reduce((a, b) => a + b, 0) / Math.max(1, times.length);
  console.log(
    `[evalWikiPool] Pool=${pool.articles.length} articles | Top-1: ${top1}/${EVAL_QUERIES.length} (${((top1 / EVAL_QUERIES.length) * 100).toFixed(1)}%) | Top-3: ${top3}/${EVAL_QUERIES.length} (${((top3 / EVAL_QUERIES.length) * 100).toFixed(1)}%) | Neg-FP: ${falsePositives}/${NEGATIVE_QUERIES.length} | Avg recall: ${avgMs.toFixed(2)}ms`,
  );
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const evalOnly = process.argv.includes('--eval-only');
  if (!evalOnly) await trainPool();
  if (fs.existsSync(path.resolve(__dirname, '../src/services/wikiMemory.js'))) {
    await evaluatePool();
  }
}
